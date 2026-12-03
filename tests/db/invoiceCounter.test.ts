// CT-INV: generate_next_invoice_number (latest: supabase/migrations/00013_pos_ticket_refund.sql:147)
// and the series as pos_checkout / pos_refund draw from it. The counter is keyed on
// (outlet_id, financial_year) only; the prefix is not part of the key.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase, ids, type TestDb } from '../helpers/db';
import { OUTLET2_PRODUCT, addOutlet2Product, checkout, checkoutRequest, financialYear, inspect, invoiceNo, rejects } from './posFlows';

describe('CT-INV invoice counter', () => {
  let base: TestDb;

  before(async () => {
    base = await createTestDatabase();
    await addOutlet2Product(base);
    await base.as(null);
  });
  after(() => base.close());

  async function withDb(fn: (t: TestDb) => Promise<void>) {
    const t = await base.fresh();
    try { await fn(t); } finally { await t.close(); }
  }

  /** Draws a number directly (EXECUTE is revoked from authenticated, so as the database owner). */
  async function draw(t: TestDb, outlet: string, fy: string, prefix: string) {
    await t.as(null);
    return t.one<string>('public.generate_next_invoice_number($1,$2,$3)', [outlet, fy, prefix]);
  }

  test('CT-INV-01 two financial years', () => withDb(async (t) => {
    const { start } = financialYear();
    const fy = (y: number) => `${y}-${String(y + 1).slice(2)}`;
    const prefix = (y: number) => `INV/${String(y).slice(2)}/`;
    const previous = start - 1;
    assert.equal(await draw(t, ids.outlet, fy(previous), prefix(previous)), `${prefix(previous)}000001`);
    assert.equal(await draw(t, ids.outlet, fy(previous), prefix(previous)), `${prefix(previous)}000002`);
    // The current year starts its own counter at 1, and checkout uses it.
    assert.equal((await checkout(t, 'cashier')).invoiceNumber, invoiceNo(1));
    assert.equal((await checkout(t, 'cashier')).invoiceNumber, invoiceNo(2));
    assert.equal(await draw(t, ids.outlet, fy(previous), prefix(previous)), `${prefix(previous)}000003`);
    const rows = await inspect(t, 'SELECT financial_year, next_number::int AS next FROM public.invoice_sequences WHERE outlet_id = $1 ORDER BY 1', [ids.outlet]);
    assert.deepEqual(rows, [{ financial_year: fy(previous), next: 4 }, { financial_year: fy(start), next: 3 }]);
  }));

  test('CT-INV-02 two outlets', () => withDb(async (t) => {
    // Register GST at outlet 2 so both outlets write invoice rows.
    await inspect(t, `INSERT INTO public.outlet_gst_registrations (outlet_id, gstin, trade_name, legal_name, composition_scheme, state_code, registered_address)
                      VALUES ($1, '29AABCS1429B2Z7', 'Second outlet', 'Sign Laban Foods India Pvt Ltd', false, '29', 'Bengaluru')`, [ids.outlet2]);
    const a1 = await checkout(t, 'cashier');
    const a2 = await checkout(t, 'cashier');
    const b1 = await checkout(t, 'cashier', { outlet: ids.outlet2, lines: [{ productId: OUTLET2_PRODUCT }] });
    const a3 = await checkout(t, 'cashier');
    assert.deepEqual([a1, a2, a3].map((o) => o.invoiceNumber), [invoiceNo(1), invoiceNo(2), invoiceNo(3)]);
    assert.equal(b1.invoiceNumber, invoiceNo(1));
    assert.equal(b1.orderNumber, 'Token #1');
    const rows = await inspect(t, 'SELECT outlet_id, invoice_number FROM public.invoices ORDER BY outlet_id, invoice_number');
    assert.deepEqual(rows, [
      { outlet_id: ids.outlet, invoice_number: invoiceNo(1) },
      { outlet_id: ids.outlet, invoice_number: invoiceNo(2) },
      { outlet_id: ids.outlet, invoice_number: invoiceNo(3) },
      { outlet_id: ids.outlet2, invoice_number: invoiceNo(1) },
    ]);
  }));

  // Finding 5, pinned: pos_refund draws the credit-note number from the same (outlet, year)
  // counter as invoices (00016_retire_pos_shifts.sql, pos_refund: generate_next_invoice_number(
  // outlet, fy, 'CN/..')), so every refund leaves a gap in the INV/ series and the CN/ series
  // starts wherever the invoice counter is. Whether credit notes need their own counter is an
  // open decision in the plan; update this test when it is made.
  test('CT-INV-03 (pins current behaviour) invoice, refund, invoice', () => withDb(async (t) => {
    const first = await checkout(t, 'cashier');
    assert.equal(first.invoiceNumber, invoiceNo(1));
    await t.as('manager');
    await t.one('public.pos_refund($1,$2,$3,$4,$5)', [first.id, 'Wrong order', null, ids.outlet, false]);
    const [note] = await inspect(t, 'SELECT credit_note_number FROM public.credit_notes');
    assert.equal(note.credit_note_number, invoiceNo(2, 'CN'));
    const second = await checkout(t, 'cashier');
    assert.equal(second.invoiceNumber, invoiceNo(3), 'INV/..000002 is never issued');
    assert.equal(second.orderNumber, 'Token #3');
  }));

  test('CT-INV-04 a sequence long enough to exceed 16 characters', () => withDb(async (t) => {
    const { fy, yy } = financialYear();
    const prefix = `INV/${yy}/`;
    await inspect(t, `INSERT INTO public.invoice_sequences (outlet_id, financial_year, prefix, next_number)
                      VALUES ($1, $2, $3, 999999999)`, [ids.outlet, fy, prefix]);
    // 7-character prefix + 9 digits = 16 characters: the last number that fits.
    const last = await draw(t, ids.outlet, fy, prefix);
    assert.equal(last, `${prefix}999999999`);
    assert.equal(last.length, 16);
    await rejects(draw(t, ids.outlet, fy, prefix), /^Invoice sequence exhausted$/);
    // Checkout refuses too, and writes nothing.
    const { request } = await checkoutRequest(t, 'cashier');
    await rejects(t.one('public.pos_checkout($1,$2)', [request, ids.outlet]), /^Invoice sequence exhausted$/);
    const [{ n }] = await inspect(t, 'SELECT count(*)::int AS n FROM public.orders');
    assert.equal(n, 0);
  }));
});

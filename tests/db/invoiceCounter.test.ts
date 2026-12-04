// CT-INV: GST document numbering (supabase/migrations/00032_gst_document_numbering.sql).
// Invoices and credit notes each have one series per GSTIN (or per outlet without one) and
// financial year; tokens have one series per outlet and financial year.
import { readFile } from 'node:fs/promises';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase, ids, type TestDb } from '../helpers/db';
import { OUTLET2_PRODUCT, addOutlet2Product, checkout, checkoutRequest, financialYear, inspect, invoiceNo, rejects } from './posFlows';

const GSTIN_A = '29AABCS1429B1Z8'; // outlet A in supabase/fixtures/demo_outlet.sql
const GSTIN_KEY = 'gstin:' + GSTIN_A;

async function registerGstin(t: TestDb, outlet: string, gstin: string) {
  await inspect(t, `INSERT INTO public.outlet_gst_registrations (outlet_id, gstin, trade_name, legal_name, composition_scheme, state_code, registered_address)
                    VALUES ($1, $2, 'Second outlet', 'Sign Laban Foods India Pvt Ltd', false, '29', 'Bengaluru')
                    ON CONFLICT (outlet_id) DO UPDATE SET gstin = excluded.gstin`, [outlet, gstin]);
}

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
    const rows = await inspect(t, `SELECT financial_year, next_number::int AS next FROM public.document_sequences
      WHERE series_key = $1 AND document_type = 'invoice' ORDER BY 1`, [GSTIN_KEY]);
    assert.deepEqual(rows, [{ financial_year: fy(previous), next: 4 }, { financial_year: fy(start), next: 3 }]);
  }));

  test('CT-INV-02 two outlets', () => withDb(async (t) => {
    // Outlet 2 has its own GSTIN, so it has its own series.
    await registerGstin(t, ids.outlet2, '29AABCS1429B2Z7');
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

  // Readiness item 3: two outlets that share a GSTIN share one invoice series, so the GSTIN never
  // issues the same number twice (Rule 46(b)). Each outlet keeps its own token numbers.
  test('CT-INV-02b two outlets sharing a GSTIN never repeat an invoice number', () => withDb(async (t) => {
    await registerGstin(t, ids.outlet2, GSTIN_A);
    const a1 = await checkout(t, 'cashier');
    const b1 = await checkout(t, 'cashier', { outlet: ids.outlet2, lines: [{ productId: OUTLET2_PRODUCT }] });
    const a2 = await checkout(t, 'cashier');
    assert.deepEqual([a1, b1, a2].map((o) => o.invoiceNumber), [invoiceNo(1), invoiceNo(2), invoiceNo(3)]);
    assert.deepEqual([a1, b1, a2].map((o) => o.orderNumber), ['Token #1', 'Token #1', 'Token #2']);
    // Credit notes share the GSTIN's credit-note series the same way.
    await t.as('manager');
    await t.one('public.pos_refund($1,$2,$3,$4,$5)', [a1.id, 'Wrong order', null, ids.outlet, false]);
    await t.one('public.pos_refund($1,$2,$3,$4,$5)', [b1.id, 'Wrong order', null, ids.outlet2, false]);
    const notes = await inspect(t, 'SELECT credit_note_number FROM public.credit_notes ORDER BY 1');
    assert.deepEqual(notes.map((n: any) => n.credit_note_number), [invoiceNo(1, 'CN'), invoiceNo(2, 'CN')]);
  }));

  // Finding 5 (fixed in 00032): credit notes have their own series, so a refund leaves no gap in
  // the invoice series and does not move the token number.
  test('CT-INV-03 invoice, refund, invoice', () => withDb(async (t) => {
    const first = await checkout(t, 'cashier');
    assert.equal(first.invoiceNumber, invoiceNo(1));
    await t.as('manager');
    await t.one('public.pos_refund($1,$2,$3,$4,$5)', [first.id, 'Wrong order', null, ids.outlet, false]);
    const [note] = await inspect(t, 'SELECT credit_note_number FROM public.credit_notes');
    assert.equal(note.credit_note_number, invoiceNo(1, 'CN'));
    const second = await checkout(t, 'cashier');
    assert.equal(second.invoiceNumber, invoiceNo(2), 'no gap in the invoice series');
    assert.equal(second.orderNumber, 'Token #2');
  }));

  test('CT-INV-04 a sequence long enough to exceed 16 characters', () => withDb(async (t) => {
    const { fy, yy } = financialYear();
    const prefix = `INV/${yy}/`;
    await inspect(t, `INSERT INTO public.document_sequences (series_key, financial_year, document_type, next_number)
                      VALUES ($1, $2, 'invoice', 999999999)`, [GSTIN_KEY, fy]);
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

  // An outlet that changes GSTIN starts the new GSTIN's series after its own earlier numbers,
  // so it never reissues them (they would also break the outlet's unique invoice number).
  test('CT-INV-05 an outlet that changes GSTIN does not reuse its own numbers', () => withDb(async (t) => {
    await checkout(t, 'cashier');
    await checkout(t, 'cashier');
    await inspect(t, `UPDATE public.outlet_gst_registrations SET gstin = '29AABCS1429B9Z1' WHERE outlet_id = $1`, [ids.outlet]);
    assert.equal((await checkout(t, 'cashier')).invoiceNumber, invoiceNo(3));
    // Moving onto a GSTIN whose series is behind this outlet's numbers skips the used ones.
    await registerGstin(t, ids.outlet2, '29AABCS1429B2Z7');
    await checkout(t, 'cashier', { outlet: ids.outlet2, lines: [{ productId: OUTLET2_PRODUCT }] });
    await inspect(t, `UPDATE public.outlet_gst_registrations SET gstin = '29AABCS1429B2Z7' WHERE outlet_id = $1`, [ids.outlet]);
    assert.equal((await checkout(t, 'cashier')).invoiceNumber, invoiceNo(4), 'numbers 2 and 3 skipped');
  }));

  // The 00032 carry-over, run against counters as they were before it: outlets that share a
  // GSTIN start that GSTIN's series after the highest of their old counters; tokens continue.
  test('CT-INV-06 the 00032 carry-over starts each series past every number already issued', () => withDb(async (t) => {
    const { fy } = financialYear();
    await registerGstin(t, ids.outlet2, GSTIN_A);
    await inspect(t, `INSERT INTO public.invoice_sequences (outlet_id, financial_year, prefix, next_number)
                      VALUES ($1, $3, 'INV/', 10), ($2, $3, 'INV/', 7)`, [ids.outlet, ids.outlet2, fy]);
    const migration = await readFile(new URL('../../supabase/migrations/00032_gst_document_numbering.sql', import.meta.url), 'utf8');
    const end = migration.indexOf('-- (end of carry-over)');
    const carryOver = migration.slice(migration.lastIndexOf('INSERT INTO public.document_sequences', end), end);
    await inspect(t, carryOver.trim().replace(/;$/, ''));
    const rows = await inspect(t, 'SELECT series_key, document_type, next_number::int AS next FROM public.document_sequences ORDER BY 1, 2');
    assert.deepEqual(rows, [
      { series_key: GSTIN_KEY, document_type: 'credit_note', next: 10 },
      { series_key: GSTIN_KEY, document_type: 'invoice', next: 10 },
      { series_key: 'outlet:' + ids.outlet, document_type: 'token', next: 10 },
      { series_key: 'outlet:' + ids.outlet2, document_type: 'token', next: 7 },
    ]);
    const sale = await checkout(t, 'cashier', { outlet: ids.outlet2, lines: [{ productId: OUTLET2_PRODUCT }] });
    assert.deepEqual([sale.invoiceNumber, sale.orderNumber], [invoiceNo(10), 'Token #7']);
  }));
});

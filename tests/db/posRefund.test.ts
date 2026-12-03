// CT-REF: pos_refund(p_order, p_reason, p_reference, p_outlet, p_cancel_ticket)
// (latest definition: supabase/migrations/00016_retire_pos_shifts.sql).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase, ids, type TestDb } from '../helpers/db';
import { OUTLET2_PRODUCT, addOutlet2Product, checkout, financialYear, inspect, rejects, ticketOf } from './posFlows';

describe('CT-REF pos_refund', () => {
  let base: TestDb;

  before(async () => {
    base = await createTestDatabase({ secondTenant: true });
    await addOutlet2Product(base);
    await base.as(null);
  });
  after(() => base.close());

  async function withDb(fn: (t: TestDb) => Promise<void>) {
    const t = await base.fresh();
    try { await fn(t); } finally { await t.close(); }
  }

  const refund = (t: TestDb, order: string, reason: string | null, reference: string | null, outlet: string | null = ids.outlet, cancelTicket = false) =>
    t.one('public.pos_refund($1,$2,$3,$4,$5)', [order, reason, reference, outlet, cancelTicket]);

  const orderRow = async (t: TestDb, id: string) =>
    (await inspect(t, 'SELECT status, cancellation_reason, pos_snapshot FROM public.orders WHERE id = $1', [id]))[0];

  test('CT-REF-01 cashier calls it', () => withDb(async (t) => {
    const order = await checkout(t, 'cashier');
    await rejects(refund(t, order.id, 'Customer changed mind', null), /^Refund approval requires a supervisor assigned to this outlet$/, '42501');
    assert.equal((await orderRow(t, order.id)).status, 'preparing');
  }));

  test('CT-REF-02 manager of outlet A, order from outlet B', () => withDb(async (t) => {
    // Same tenant, the other outlet (the manager also works there).
    const other = await checkout(t, 'cashier', { outlet: ids.outlet2, lines: [{ productId: OUTLET2_PRODUCT }] });
    // Another tenant.
    const foreign = await checkout(t, 'cashierB', { outlet: ids.outletB, lines: [{ productId: ids.productB }] });
    await t.as('manager');
    await rejects(refund(t, other.id, 'Wrong order', null, ids.outlet), /^Order not found$/);
    await rejects(refund(t, foreign.id, 'Wrong order', null, ids.outlet), /^Order not found$/);
    assert.equal((await orderRow(t, other.id)).status, 'preparing');
    assert.equal((await orderRow(t, foreign.id)).status, 'preparing');
    // Control: from the order's own outlet the same manager can refund it.
    await t.as('manager');
    await refund(t, other.id, 'Wrong order', null, ids.outlet2);
    assert.equal((await orderRow(t, other.id)).status, 'refunded');
  }));

  test('CT-REF-03 p_outlet differs from the caller\'s resolved outlet', () => withDb(async (t) => {
    const order = await checkout(t, 'cashier');
    await t.as('manager');
    // No outlet: the session resolves to the primary outlet, which is not p_outlet (null).
    await rejects(refund(t, order.id, 'Reason', null, null), /^Refund approval requires a supervisor/, '42501');
    // An outlet the manager does not belong to.
    await rejects(refund(t, order.id, 'Reason', null, ids.outletB), /^Refund approval requires a supervisor/, '42501');
    assert.equal((await orderRow(t, order.id)).status, 'preparing');
  }));

  test('CT-REF-04 empty reason; 501-character reason', () => withDb(async (t) => {
    const order = await checkout(t, 'cashier');
    await t.as('manager');
    for (const reason of [null, '', '   ', 'r'.repeat(501)]) {
      await rejects(refund(t, order.id, reason, null), /^Enter a refund reason$/);
    }
    await refund(t, order.id, `  ${'r'.repeat(500)}  `, null);
    const row = await orderRow(t, order.id);
    assert.equal(row.status, 'refunded');
    assert.equal(row.cancellation_reason, 'r'.repeat(500), 'reason is trimmed');
  }));

  test('CT-REF-05 credit note', () => withDb(async (t) => {
    const order = await checkout(t, 'cashier', { lines: [{ productId: '30000000-0000-0000-0000-000000000001', quantity: 3 }] });
    await t.as('manager');
    await refund(t, order.id, '  Cold food  ', null);
    const [invoice] = await inspect(t, `SELECT id, grand_total::float8 AS total, cgst_amount::float8 AS cgst,
                                               sgst_amount::float8 AS sgst, igst_amount::float8 AS igst
                                        FROM public.invoices WHERE order_id = $1`, [order.id]);
    const notes = await inspect(t, `SELECT invoice_id, credit_note_number, financial_year, reason, outlet_id, tenant_id,
                                           amount::float8 AS amount, cgst_amount::float8 AS cgst, sgst_amount::float8 AS sgst,
                                           igst_amount::float8 AS igst
                                    FROM public.credit_notes`);
    assert.equal(notes.length, 1);
    const [note] = notes;
    assert.match(note.credit_note_number, new RegExp(`^CN/${financialYear().yy}/\\d{6}$`));
    assert.deepEqual(
      { ...note, credit_note_number: undefined },
      {
        invoice_id: invoice.id, credit_note_number: undefined, financial_year: financialYear().fy, reason: 'Cold food',
        outlet_id: ids.outlet, tenant_id: ids.tenant,
        amount: invoice.total, cgst: invoice.cgst, sgst: invoice.sgst, igst: invoice.igst,
      },
    );
    assert.equal(note.amount, order.total);
    assert.equal((await orderRow(t, order.id)).pos_snapshot.creditNoteNumber, note.credit_note_number);
  }));

  test('CT-REF-06 GST off', () => withDb(async (t) => {
    await t.as('owner');
    await t.one('public.update_pos_preferences($1,$2)', [{ isGstEnabled: false }, ids.outlet]);
    const order = await checkout(t, 'cashier');
    await t.as('manager');
    await refund(t, order.id, 'Spilled', null);
    assert.equal((await inspect(t, 'SELECT * FROM public.credit_notes')).length, 0);
    const row = await orderRow(t, order.id);
    assert.equal(row.status, 'refunded');
    assert.equal(row.pos_snapshot.paymentStatus, 'refunded');
    assert.equal(row.pos_snapshot.creditNoteNumber, null);
    const [payment] = await inspect(t, 'SELECT status FROM public.payments WHERE order_id = $1', [order.id]);
    assert.equal(payment.status, 'refunded');
  }));

  test('CT-REF-07 payment row', () => withDb(async (t) => {
    const order = await checkout(t, 'cashier', { paymentMode: 'card', paymentReference: 'TXN-1001' });
    await t.as('manager');
    // A card refund needs the terminal's reference.
    await rejects(refund(t, order.id, 'Double charged', '  '), /^Enter the refund reference from the payment provider or terminal$/);
    await t.as('manager');
    await refund(t, order.id, 'Double charged', '  RF-77  ');
    const payments = await inspect(t, 'SELECT status, metadata FROM public.payments WHERE order_id = $1', [order.id]);
    assert.equal(payments.length, 1);
    const [payment] = payments;
    assert.equal(payment.status, 'refunded');
    assert.equal(payment.metadata.refundReference, 'RF-77');
    assert.equal(payment.metadata.refundApprovedBy, ids.profile.manager);
    assert.ok(!Number.isNaN(Date.parse(payment.metadata.refundRecordedAt)), 'refundRecordedAt is a timestamp');
    assert.equal(payment.metadata.recording_method, 'cashier_recorded', 'existing metadata kept');
  }));

  test('CT-REF-08 audit log', () => withDb(async (t) => {
    const order = await checkout(t, 'cashier');
    await t.as('manager');
    await refund(t, order.id, ' Wrong item ', null);
    const logs = await inspect(t, `SELECT tenant_id, outlet_id, actor_profile_id, entity_type, entity_id, metadata
                                   FROM public.audit_logs WHERE action = 'order.refunded'`);
    assert.equal(logs.length, 1);
    const [note] = await inspect(t, 'SELECT credit_note_number FROM public.credit_notes');
    assert.deepEqual(logs[0], {
      tenant_id: ids.tenant, outlet_id: ids.outlet, actor_profile_id: ids.profile.manager,
      entity_type: 'order', entity_id: order.id,
      metadata: { amount: order.total, reason: 'Wrong item', creditNote: note.credit_note_number },
    });
  }));

  test('CT-REF-09 cancel-ticket flag on a completed order', () => withDb(async (t) => {
    const order = await checkout(t, 'cashier');
    const ticket = await ticketOf(t, order.id);
    await t.as('kitchen');
    for (let i = 0; i < 3; i++) await t.one('public.pos_ticket($1,$2,$3,$4)', [ticket.id, 'advance', null, ids.outlet]);
    assert.equal((await orderRow(t, order.id)).status, 'completed');
    await t.as('manager');
    await rejects(refund(t, order.id, 'Late', null, ids.outlet, true), /^Ticket is no longer active$/);
    assert.equal((await orderRow(t, order.id)).status, 'completed');
    assert.equal((await inspect(t, 'SELECT * FROM public.credit_notes')).length, 0);
    // Without the flag a completed order can still be refunded.
    await t.as('manager');
    await refund(t, order.id, 'Late', null, ids.outlet, false);
    assert.equal((await orderRow(t, order.id)).status, 'refunded');
  }));

  test('CT-REF-10 zero-total order paid by card', () => withDb(async (t) => {
    const order = await checkout(t, 'manager', { discountPercent: 100, paymentMode: 'card' });
    assert.equal(order.total, 0);
    await t.as('manager');
    await refund(t, order.id, 'Comp meal', null);
    assert.equal((await orderRow(t, order.id)).status, 'refunded');
  }));

  test('CT-REF-11 second refund of the same order', () => withDb(async (t) => {
    const order = await checkout(t, 'cashier');
    await t.as('manager');
    await refund(t, order.id, 'First reason', null);
    const [before] = await inspect(t, 'SELECT next_number FROM public.invoice_sequences WHERE outlet_id = $1', [ids.outlet]);
    await t.as('manager');
    await refund(t, order.id, 'Second reason', null); // returns without an error
    assert.equal((await inspect(t, 'SELECT * FROM public.credit_notes')).length, 1);
    assert.equal((await inspect(t, "SELECT * FROM public.audit_logs WHERE action = 'order.refunded'")).length, 1);
    assert.equal((await orderRow(t, order.id)).cancellation_reason, 'First reason');
    const [afterRow] = await inspect(t, 'SELECT next_number FROM public.invoice_sequences WHERE outlet_id = $1', [ids.outlet]);
    assert.equal(afterRow.next_number, before.next_number, 'no number drawn');
  }));
});

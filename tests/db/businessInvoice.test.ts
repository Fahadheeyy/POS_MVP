// CT-B2B: tax invoice details and business (B2B) invoices
// (supabase/migrations/00033_receipt_tax_invoice_fields.sql).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase, ids, type TestDb } from '../helpers/db';
import { checkout, checkoutRequest, inspect, rejects } from './posFlows';
import { gstinCheckCharacter, isValidGstin } from '../../lib/tax/gstin';

const BUYER = { customerName: 'Acme Traders Pvt Ltd', customerGstin: '27AAPFU0939F1ZV', customerAddress: '4 MG Road, Pune 411001' };

describe('CT-B2B business invoices', () => {
  let base: TestDb;

  before(async () => {
    base = await createTestDatabase();
    await base.as(null);
  });
  after(() => base.close());

  async function withDb(fn: (t: TestDb) => Promise<void>) {
    const t = await base.fresh();
    try { await fn(t); } finally { await t.close(); }
  }

  async function sell(t: TestDb, override: Record<string, unknown>) {
    const { request, outlet } = await checkoutRequest(t, 'cashier', { override });
    return t.one('public.pos_checkout($1,$2)', [request, outlet]);
  }

  test('CT-B2B-01 outlet settings carry the supplier legal name and state name', () => withDb(async (t) => {
    const [{ settings }] = await inspect(t, 'SELECT public.pos_outlet_settings($1) AS settings', [ids.outlet]);
    assert.equal(settings.legalName, 'Sign Laban Foods India Pvt Ltd');
    assert.equal(settings.tradeName, 'Sign Laban Indiranagar');
    assert.equal(settings.stateName, 'Karnataka');
    assert.equal(settings.stateCode, '29');
  }));

  test('CT-B2B-02 a sale billed to a GSTIN is a B2B invoice', () => withDb(async (t) => {
    const order = await sell(t, { ...BUYER, customerGstin: ' 27aapfu0939f1zv ' });
    assert.equal(order.customerGstin, '27AAPFU0939F1ZV', 'trimmed and upper-cased');
    assert.equal(order.customerAddress, BUYER.customerAddress);
    assert.equal(order.customerName, BUYER.customerName);
    assert.equal(order.receiptSettings.legalName, 'Sign Laban Foods India Pvt Ltd');
    assert.equal(order.receiptSettings.stateName, 'Karnataka');
    const [invoice] = await inspect(t, `SELECT customer_gstin, customer_address, customer_name, b2b_b2c_type,
      place_of_supply_state_code FROM public.invoices WHERE order_id = $1`, [order.id]);
    assert.deepEqual(invoice, {
      customer_gstin: '27AAPFU0939F1ZV', customer_address: BUYER.customerAddress, customer_name: BUYER.customerName,
      b2b_b2c_type: 'B2B',
      // Restaurant service is supplied where it is performed: the outlet's state, even for a Pune buyer.
      place_of_supply_state_code: '29',
    });
    const [row] = await inspect(t, 'SELECT customer_gstin FROM public.orders WHERE id = $1', [order.id]);
    assert.equal(row.customer_gstin, '27AAPFU0939F1ZV');
    assert.ok(order.cgst > 0 && order.cgst === order.sgst, 'intra-state: CGST + SGST');
  }));

  test('CT-B2B-03 a walk-in sale stays B2C', () => withDb(async (t) => {
    const order = await checkout(t, 'cashier');
    assert.equal(order.customerGstin, null);
    const [invoice] = await inspect(t, 'SELECT customer_gstin, b2b_b2c_type FROM public.invoices WHERE order_id = $1', [order.id]);
    assert.deepEqual(invoice, { customer_gstin: null, b2b_b2c_type: 'B2C_SMALL' });
  }));

  test('CT-B2B-04 a GSTIN with a wrong check character or format is refused', () => withDb(async (t) => {
    for (const gstin of ['27AAPFU0939F1ZW', '27AAPFU0939F1Z', 'ABCDEFGHIJKLMNO', '27AAPFU0939F0ZV']) {
      await rejects(sell(t, { ...BUYER, customerGstin: gstin }), /^Customer GSTIN is not valid\. Check all 15 characters\.$/);
    }
    const [{ count }] = await inspect(t, 'SELECT count(*)::int AS count FROM public.orders');
    assert.equal(count, 0, 'nothing recorded');
  }));

  test('CT-B2B-05 a business invoice needs the buyer name and address', () => withDb(async (t) => {
    const message = /^A business invoice needs the customer's registered name and address$/;
    await rejects(sell(t, { ...BUYER, customerName: '' }), message);
    await rejects(sell(t, { ...BUYER, customerName: 'Guest' }), message);
    await rejects(sell(t, { ...BUYER, customerAddress: '  ' }), message);
    await rejects(sell(t, { ...BUYER, customerAddress: 'x'.repeat(301) }), /^Invalid checkout request$/);
  }));

  test('CT-B2B-06 an outlet with GST off cannot bill a GSTIN', () => withDb(async (t) => {
    await t.as('owner');
    await t.one('public.update_pos_preferences($1,$2)', [{ isGstEnabled: false }, ids.outlet]);
    await rejects(sell(t, BUYER), /^This outlet does not issue GST invoices, so it cannot bill a customer GSTIN$/);
  }));

  test('CT-B2B-07 the database and the register agree on GSTIN validity', () => withDb(async (t) => {
    const samples = ['27AAPFU0939F1ZV', '29AAGCB7383J1Z4', '27AAPFU0939F1ZW', '29AABCS1429B1Z8', '07AAACI1681G1ZM'];
    // Valid GSTINs built by the register's own rule, to cover more check characters.
    for (const first14 of ['01ABCDE1234F1Z', '10PQRST9876K2Z', '24ZZZZZ0000Z9Z', '33AAAAA1111A1Z', '36BCDEF5678GAZ']) {
      samples.push(first14 + gstinCheckCharacter(first14));
    }
    await t.as(null);
    for (const gstin of samples) {
      assert.equal(await t.one<boolean>('public.is_valid_gstin($1)', [gstin]), isValidGstin(gstin), gstin);
    }
    assert.equal(await t.one<boolean>('public.is_valid_gstin($1)', [null]), false);
  }));
});

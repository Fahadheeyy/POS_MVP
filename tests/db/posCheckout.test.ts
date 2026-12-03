// CT-CHK: pos_checkout (latest definition: supabase/migrations/00017_direct_pos_checkout.sql).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase, ids, type TestDb } from '../helpers/db';
import {
  CRUNCH, PRODUCT, PRODUCT2, SAUCES, checkout, checkoutRequest, financialYear, inspect, invoiceNo, rejects,
} from './posFlows';

const CATEGORY = '10000000-0000-0000-0000-000000000001';
const REQUIRED_GROUP = '20000000-0000-4000-8000-0000000000c1';
const REQUIRED_OPTION = '21000000-0000-4000-8000-0000000000c1';
const WITH_REQUIRED = '30000000-0000-4000-8000-0000000000c1'; // product with a required group (min 1, max 1)
const NO_GROUPS = '30000000-0000-4000-8000-0000000000c2'; // product with no add-on groups
const OUTLET2_ONLY = '30000000-0000-4000-8000-0000000000c3'; // product scoped to outlet 2
const HALF_RUPEE = '30000000-0000-4000-8000-0000000000c4'; // 99.50: rounds when GST is on

describe('CT-CHK pos_checkout', () => {
  let base: TestDb;

  before(async () => {
    base = await createTestDatabase({ secondTenant: true });
    await base.as(null);
    await base.rows(
      `INSERT INTO public.products (id, tenant_id, outlet_id, category_id, name, price, hsn_sac_code) VALUES
         ($1, $5, $6, $8, 'QA Required Group', 100, '996331'),
         ($2, $5, $6, $8, 'QA No Groups', 150, '996331'),
         ($3, $5, $7, $8, 'QA Outlet 2 Only', 200, '996331'),
         ($4, $5, $6, $8, 'QA Half Rupee', 99.50, '996331')`,
      [WITH_REQUIRED, NO_GROUPS, OUTLET2_ONLY, HALF_RUPEE, ids.tenant, ids.outlet, ids.outlet2, CATEGORY],
    );
    await base.rows(
      `INSERT INTO public.modifier_groups (id, tenant_id, outlet_id, name, min_selection, max_selection, is_required)
       VALUES ($1, $2, $3, 'QA Pick One', 1, 1, true)`,
      [REQUIRED_GROUP, ids.tenant, ids.outlet],
    );
    await base.rows(
      `INSERT INTO public.modifier_options (id, group_id, name, price_delta, display_order) VALUES ($1, $2, 'QA Choice', 10, 1)`,
      [REQUIRED_OPTION, REQUIRED_GROUP],
    );
    await base.rows('INSERT INTO public.product_modifier_groups (product_id, group_id) VALUES ($1, $2)', [WITH_REQUIRED, REQUIRED_GROUP]);
  });
  after(() => base.close());

  async function withDb(fn: (t: TestDb) => Promise<void>) {
    const t = await base.fresh();
    try { await fn(t); } finally { await t.close(); }
  }

  const send = (t: TestDb, request: unknown, outlet = ids.outlet) => t.one('public.pos_checkout($1,$2)', [request, outlet]);

  test('CT-CHK-01 cashier sends a discount above 0', () => withDb(async (t) => {
    const { request } = await checkoutRequest(t, 'cashier', { discountPercent: 10 });
    await rejects(send(t, request), /^Discount permission required$/, '42501');
    const [{ n }] = await inspect(t, 'SELECT count(*)::int AS n FROM public.orders');
    assert.equal(n, 0);
  }));

  test('CT-CHK-02 manager sends 10% and 100%', () => withDb(async (t) => {
    // 2 x 320 = 640; 10% = 64; taxable 576; CGST = SGST = 14.40; 604.80 rounds to 605.
    const ten = await checkoutRequest(t, 'manager', { discountPercent: 10, lines: [{ productId: PRODUCT, quantity: 2 }] });
    const order = await send(t, ten.request);
    assert.equal(order.subtotal, 640);
    assert.equal(order.discount, 64);
    assert.equal(order.cgst, 14.4);
    assert.equal(order.total, 605);
    assert.equal(order.total, ten.totals.grandTotal);
    const [payment] = await inspect(t, 'SELECT amount::float8 AS amount FROM public.payments WHERE order_id = $1', [order.id]);
    assert.equal(payment.amount, 605);

    const full = await checkoutRequest(t, 'manager', { discountPercent: 100, lines: [{ productId: PRODUCT, quantity: 2 }] });
    const free = await send(t, full.request);
    assert.equal(free.discount, 640);
    assert.equal(free.tax, 0);
    assert.equal(free.total, 0);
    assert.equal(free.total, full.totals.grandTotal);
    const payments = await inspect(t, 'SELECT * FROM public.payments WHERE order_id = $1', [free.id]);
    assert.equal(payments.length, 0, 'no payment row for a zero total');
    const [row] = await inspect(t, 'SELECT grand_total::float8 AS total, discount_total::float8 AS discount FROM public.orders WHERE id = $1', [free.id]);
    assert.deepEqual(row, { total: 0, discount: 640 });
  }));

  test('CT-CHK-03 dine_in with no table number', () => withDb(async (t) => {
    const { request } = await checkoutRequest(t, 'cashier', { orderType: 'dine_in' });
    await rejects(send(t, request), /^Invalid checkout request$/);
    const blank = await checkoutRequest(t, 'cashier', { orderType: 'dine_in', tableNumber: '   ' });
    await rejects(send(t, blank.request), /^Invalid checkout request$/);
    const ok = await checkoutRequest(t, 'cashier', { orderType: 'dine_in', tableNumber: 'T4' });
    assert.equal((await send(t, ok.request)).tableNumber, 'T4');
  }));

  test('CT-CHK-04 unknown payment mode or order type; 0 items; 101 items', () => withDb(async (t) => {
    const cases: Record<string, unknown>[] = [
      { paymentMode: 'crypto' },
      { orderType: 'pickup' },
      { items: [] },
      { items: Array.from({ length: 101 }, () => ({ productId: PRODUCT, quantity: 1, addOns: [] })) },
    ];
    for (const override of cases) {
      const { request } = await checkoutRequest(t, 'cashier', { override });
      await rejects(send(t, request), /^Invalid checkout request$/, undefined);
    }
    const [{ n }] = await inspect(t, 'SELECT count(*)::int AS n FROM public.orders');
    assert.equal(n, 0);
  }));

  test('CT-CHK-05 quantity 0 and 1001; note of 501 characters', () => withDb(async (t) => {
    for (const line of [
      { productId: PRODUCT, quantity: 0 },
      { productId: PRODUCT, quantity: 1001 },
      { productId: PRODUCT, quantity: 1, notes: 'n'.repeat(501) },
    ]) {
      const { request } = await checkoutRequest(t, 'cashier', { lines: [line] });
      await rejects(send(t, request), /^Invalid item quantity or note$/);
    }
    // Boundaries are accepted.
    const ok = await checkoutRequest(t, 'cashier', { lines: [{ productId: PRODUCT, quantity: 1000, notes: 'n'.repeat(500) }] });
    assert.equal((await send(t, ok.request)).items[0].quantity, 1000);
  }));

  test('CT-CHK-06 payment mode switched off in settings', () => withDb(async (t) => {
    await t.as('manager');
    await t.one('public.update_pos_preferences($1,$2)', [{ enabledPayments: { cash: true, upi: false, card: true } }, ids.outlet]);
    const { request } = await checkoutRequest(t, 'cashier', { paymentMode: 'upi', paymentReference: 'UPI-1' });
    await rejects(send(t, request), /^This payment method is disabled$/);
    const card = await checkoutRequest(t, 'cashier', { paymentMode: 'card', paymentReference: 'CARD-1' });
    assert.equal((await send(t, card.request)).paymentMode, 'card');
  }));

  test('CT-CHK-07 product marked unavailable', () => withDb(async (t) => {
    const { request } = await checkoutRequest(t, 'cashier');
    await inspect(t, 'UPDATE public.products SET is_active = false WHERE id = $1', [PRODUCT]);
    await t.as('cashier');
    await rejects(send(t, request), /^An item is no longer available$/);
  }));

  test('CT-CHK-08 product or add-on from another tenant or another outlet', () => withDb(async (t) => {
    // Products: tenant B's product, and a tenant A product scoped to outlet 2, sold at outlet A.
    for (const productId of [ids.productB, OUTLET2_ONLY]) {
      const { request } = await checkoutRequest(t, 'cashier', { lines: [{ productId }] });
      await rejects(send(t, request), /^An item is no longer available$/);
    }
    // Add-ons: a tenant B group and an outlet 2 group, each (wrongly) linked to an outlet A product.
    const foreignGroups = [
      { group: '20000000-0000-4000-8000-0000000000d1', option: '21000000-0000-4000-8000-0000000000d1', tenant: ids.tenantB, outlet: ids.outletB },
      { group: '20000000-0000-4000-8000-0000000000d2', option: '21000000-0000-4000-8000-0000000000d2', tenant: ids.tenant, outlet: ids.outlet2 },
    ];
    for (const g of foreignGroups) {
      await inspect(t, `INSERT INTO public.modifier_groups (id, tenant_id, outlet_id, name, min_selection, max_selection, is_required)
                        VALUES ($1, $2, $3, 'QA Foreign', 0, 1, false)`, [g.group, g.tenant, g.outlet]);
      await inspect(t, `INSERT INTO public.modifier_options (id, group_id, name, price_delta, display_order) VALUES ($1, $2, 'QA Foreign Option', 5, 1)`, [g.option, g.group]);
      await inspect(t, 'INSERT INTO public.product_modifier_groups (product_id, group_id) VALUES ($1, $2)', [NO_GROUPS, g.group]);
      const { request } = await checkoutRequest(t, 'cashier', { lines: [{ productId: NO_GROUPS, addOns: [g.option] }] });
      await rejects(send(t, request), /^A modifier is no longer available$/);
      // The same option sold as a stand-alone "addon_" line is refused too.
      const standalone = await checkoutRequest(t, 'cashier', { lines: [{ productId: `addon_${g.option}` }] });
      await rejects(send(t, standalone.request), /^An item is no longer available$/);
    }
  }));

  test('CT-CHK-09 required add-on group left empty; group over its maximum', () => withDb(async (t) => {
    const empty = await checkoutRequest(t, 'cashier', { lines: [{ productId: WITH_REQUIRED }] });
    await rejects(send(t, empty.request), /^Modifier selection does not match the menu$/);
    const over = await checkoutRequest(t, 'cashier', { lines: [{ productId: PRODUCT, addOns: SAUCES.options.slice(0, 4) }] });
    await rejects(send(t, over.request), /^Modifier selection does not match the menu$/);
    const ok = await checkoutRequest(t, 'cashier', { lines: [{ productId: WITH_REQUIRED, addOns: [REQUIRED_OPTION] }] });
    assert.equal((await send(t, ok.request)).items[0].unitPrice, 110);
  }));

  test('CT-CHK-10 add-on not linked to the product; more than 30 add-ons', () => withDb(async (t) => {
    const unlinked = await checkoutRequest(t, 'cashier', { lines: [{ productId: NO_GROUPS, addOns: [SAUCES.options[0]] }] });
    await rejects(send(t, unlinked.request), /^A modifier is no longer available$/);
    const many = await checkoutRequest(t, 'cashier', {
      lines: [{ productId: PRODUCT, addOns: Array.from({ length: 31 }, () => crypto.randomUUID()) }],
    });
    await rejects(send(t, many.request), /^Invalid modifiers$/);
  }));

  test('CT-CHK-11 price changed after the cart was built', () => withDb(async (t) => {
    const { request } = await checkoutRequest(t, 'cashier');
    await inspect(t, 'UPDATE public.products SET price = 330 WHERE id = $1', [PRODUCT]);
    await t.as('cashier');
    await rejects(send(t, request), /^Menu prices or taxes changed\. Review the cart and try again\.$/);
  }));

  test('CT-CHK-12 GST off', () => withDb(async (t) => {
    await t.as('owner');
    await t.one('public.update_pos_preferences($1,$2)', [{ isGstEnabled: false }, ids.outlet]);
    const order = await checkout(t, 'cashier', { lines: [{ productId: HALF_RUPEE }] });
    assert.equal(order.tax, 0);
    assert.equal(order.cgst, 0);
    assert.equal(order.roundingAdjustment, 0);
    assert.equal(order.total, 99.5, 'not rounded to the rupee');
    assert.equal(order.orderNumber, 'Token #1');
    // Pinned: the token comes from the invoice counter, so an INV/ number is still drawn and kept
    // in the order snapshot (the receipt prints it as "Invoice No (Rule 46)") with no invoice row.
    assert.equal(order.invoiceNumber, invoiceNo(1));
    const invoices = await inspect(t, 'SELECT * FROM public.invoices WHERE order_id = $1', [order.id]);
    assert.equal(invoices.length, 0);
  }));

  test('CT-CHK-13 GST on, outlet has no state', () => withDb(async (t) => {
    await inspect(t, 'UPDATE public.outlets SET state_id = NULL WHERE id = $1', [ids.outlet]);
    await inspect(t, 'DELETE FROM public.pos_preferences WHERE outlet_id = $1', [ids.outlet]);
    const [{ settings }] = await inspect(t, 'SELECT public.pos_outlet_settings($1) AS settings', [ids.outlet]);
    assert.equal(settings.isGstEnabled, true);
    assert.equal(settings.stateCode, null);
    const { request } = await checkoutRequest(t, 'cashier');
    await rejects(send(t, request), /^Configure the outlet state before issuing invoices$/);
  }));

  test('CT-CHK-14 same sale ID sent by a different cashier', () => withDb(async (t) => {
    const { request } = await checkoutRequest(t, 'cashier');
    const first = await send(t, request);
    // The fixture has one cashier in outlet A; the manager also holds orders.create.
    await t.as('manager');
    await rejects(send(t, request), /duplicate key value violates unique constraint "orders_pkey"/, '23505');
    const rows = await inspect(t, 'SELECT created_by, grand_total::float8 AS total, pos_request, item_count FROM public.orders WHERE id = $1', [first.id]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].created_by, ids.profile.cashier);
    assert.equal(rows[0].total, first.total);
    assert.equal(rows[0].item_count, 1);
    assert.deepEqual(rows[0].pos_request, request);
    const [{ n }] = await inspect(t, 'SELECT count(*)::int AS n FROM public.payments WHERE order_id = $1', [first.id]);
    assert.equal(n, 1);
  }));

  test('CT-CHK-15 ten checkouts', () => withDb(async (t) => {
    const numbers: string[] = [];
    for (let i = 0; i < 10; i++) numbers.push((await checkout(t, 'cashier')).invoiceNumber);
    const expected = Array.from({ length: 10 }, (_, i) => invoiceNo(i + 1));
    assert.deepEqual(numbers, expected);
    assert.match(expected[0], new RegExp(`^INV/${financialYear().yy}/000001$`));
    const rows = await inspect(t, 'SELECT invoice_number FROM public.invoices ORDER BY invoice_number');
    assert.deepEqual(rows.map((r) => r.invoice_number), expected);
  }));

  test('CT-CHK-16 a refused checkout between two good ones', () => withDb(async (t) => {
    assert.equal((await checkout(t, 'cashier')).invoiceNumber, invoiceNo(1));
    // Both refusals happen after pos_checkout has drawn an invoice number; the rollback returns it.
    const stale = await checkoutRequest(t, 'cashier', { override: { expectedTotal: 1 } });
    await rejects(send(t, stale.request), /^Menu prices or taxes changed/);
    const unavailable = await checkoutRequest(t, 'cashier', { lines: [{ productId: ids.productB }] });
    await rejects(send(t, unavailable.request), /^An item is no longer available$/);
    assert.equal((await checkout(t, 'cashier')).invoiceNumber, invoiceNo(2));
  }));

  test('CT-CHK-17 reference of 81 characters; cash above 100,000,000', () => withDb(async (t) => {
    const longRef = await checkoutRequest(t, 'cashier', { paymentMode: 'card', paymentReference: 'R'.repeat(81) });
    await rejects(send(t, longRef.request), /^Payment reference must be 80 characters or fewer$/);
    const rich = await checkoutRequest(t, 'cashier', { cashTendered: 100_000_001 });
    await rejects(send(t, rich.request), /^Cash tendered must cover the full amount$/);
    const ok = await checkoutRequest(t, 'cashier', { paymentMode: 'card', paymentReference: 'R'.repeat(80) });
    assert.equal((await send(t, ok.request)).paymentReference, 'R'.repeat(80));
    const max = await checkoutRequest(t, 'cashier', { cashTendered: 100_000_000 });
    assert.equal((await send(t, max.request)).cashTendered, 100_000_000);
  }));

  // Plan: "Works, or fails with a clear message. Not verified." Today the session falls back to the
  // platform_admins id as the actor, which is not a profiles id, so the orders.created_by foreign
  // key refuses the insert with a raw constraint error (no order, no invoice number used up).
  test('CT-CHK-18 (pins current behaviour) super admin with no profile row checks out', () => withDb(async (t) => {
    const { request } = await checkoutRequest(t, 'admin');
    const session = await t.one('public.get_pos_session($1)', [ids.outlet]);
    assert.equal(session.outletId, ids.outlet);
    assert.ok(session.effectivePermissions.includes('orders.create'));
    await rejects(send(t, request), /violates foreign key constraint "orders_created_by_fkey"/, '23503');
    const [{ n }] = await inspect(t, 'SELECT count(*)::int AS n FROM public.orders');
    assert.equal(n, 0);
    assert.equal((await checkout(t, 'cashier')).invoiceNumber, invoiceNo(1));
  }));

  test('CT-CHK-19 receipt snapshot when Wi-Fi printing is off', () => withDb(async (t) => {
    await t.as('owner');
    await t.one('public.update_pos_preferences($1,$2)', [{ wifiPassword: 'guest-secret', showWifiOnReceipt: false }, ids.outlet]);
    const order = await checkout(t, 'cashier');
    assert.equal('wifiPassword' in order.receiptSettings, false);
    const [row] = await inspect(t, `SELECT o.pos_snapshot, i.immutable_payload_snapshot AS invoice
                                    FROM public.orders o JOIN public.invoices i ON i.order_id = o.id WHERE o.id = $1`, [order.id]);
    assert.doesNotMatch(JSON.stringify(row), /guest-secret|wifiPassword/);
    // Contrast: when Wi-Fi printing is on, the password is part of the receipt.
    await t.as('owner');
    await t.one('public.update_pos_preferences($1,$2)', [{ showWifiOnReceipt: true }, ids.outlet]);
    assert.equal((await checkout(t, 'cashier')).receiptSettings.wifiPassword, 'guest-secret');
  }));

  test('CT-CHK-20 rows written', () => withDb(async (t) => {
    const lines = [
      { productId: PRODUCT, quantity: 2, addOns: [SAUCES.options[0], CRUNCH.options[0]] },
      { productId: PRODUCT2, quantity: 1, notes: 'no nuts' },
    ];
    const { request, totals } = await checkoutRequest(t, 'cashier', { lines });
    const order = await t.one('public.pos_checkout($1,$2)', [request, ids.outlet]);
    assert.equal(order.total, totals.grandTotal);

    const count = async (table: string) =>
      (await inspect(t, `SELECT count(*)::int AS n FROM public.${table} WHERE order_id = $1`, [order.id]))[0].n;
    assert.equal((await inspect(t, 'SELECT 1 FROM public.orders WHERE id = $1', [order.id])).length, 1);
    assert.equal(await count('kds_tickets'), 1);
    assert.equal(await count('payments'), 1);
    assert.equal(await count('invoices'), 1);

    const [o] = await inspect(t, `SELECT status, outlet_id, tenant_id, created_by, item_count, order_number,
                                         grand_total::float8 AS total FROM public.orders WHERE id = $1`, [order.id]);
    assert.deepEqual(o, {
      status: 'preparing', outlet_id: ids.outlet, tenant_id: ids.tenant, created_by: ids.profile.cashier,
      item_count: 2, order_number: 'Token #1', total: order.total,
    });
    const [payment] = await inspect(t, 'SELECT payment_method, amount::float8 AS amount, status, collected_by FROM public.payments WHERE order_id = $1', [order.id]);
    assert.deepEqual(payment, { payment_method: 'cash', amount: order.total, status: 'success', collected_by: ids.profile.cashier });
    const [invoice] = await inspect(t, 'SELECT invoice_number, grand_total::float8 AS total, financial_year FROM public.invoices WHERE order_id = $1', [order.id]);
    assert.deepEqual(invoice, { invoice_number: order.invoiceNumber, total: order.total, financial_year: financialYear().fy });

    const items = await inspect(t, `SELECT id, product_id, quantity, unit_price::float8 AS unit, total_price::float8 AS total, notes
                                    FROM public.order_items WHERE order_id = $1 ORDER BY unit DESC`, [order.id]);
    assert.deepEqual(items.map(({ id: _id, ...rest }) => rest), [
      { product_id: PRODUCT, quantity: 2, unit: 320 + 60 + 40, total: 2 * 420, notes: null },
      { product_id: PRODUCT2, quantity: 1, unit: 280, total: 280, notes: 'no nuts' },
    ]);
    const modifiers = await inspect(t, `SELECT modifier_option_id FROM public.order_item_modifiers WHERE order_item_id = $1 ORDER BY 1`, [items[0].id]);
    assert.deepEqual(modifiers.map((m) => m.modifier_option_id), [SAUCES.options[0], CRUNCH.options[0]].sort());

    const ticketItems = await inspect(t, `SELECT ti.order_item_id, ti.status FROM public.kds_ticket_items ti
                                          JOIN public.kds_tickets k ON k.id = ti.ticket_id WHERE k.order_id = $1`, [order.id]);
    assert.deepEqual(ticketItems.map((i) => i.order_item_id).sort(), items.map((i) => i.id).sort());
    const [ticket] = await inspect(t, 'SELECT pos_snapshot FROM public.kds_tickets WHERE order_id = $1', [order.id]);
    assert.deepEqual(
      ticket.pos_snapshot.items.map((i: any) => [i.productId, i.quantity, i.isReady]),
      [[PRODUCT, 2, false], [PRODUCT2, 1, false]],
    );
    assert.deepEqual(order.items.map((i: any) => [i.product.id, i.quantity, i.lineTotal]), [[PRODUCT, 2, 840], [PRODUCT2, 1, 280]]);
  }));
});

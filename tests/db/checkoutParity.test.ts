// CT-PAR: the browser's checkout total must equal the total pos_checkout computes.
// pos_checkout refuses any request whose expectedTotal differs ("Menu prices or taxes changed"),
// so a disagreement means a sale that can never go through, however often it is retried.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateCheckoutTotals } from '../../lib/tax/checkoutTotals';
import { DEFAULT_ROLE_PERMISSIONS } from '../../lib/rbac/permissions';
import { cartLine, createTestDatabase, ids, type TestDb, type UserKey } from '../helpers/db';

const WHOLE_DISCOUNTS = [0, 5, 10, 15, 20, 25, 33, 50, 75, 99, 100];
const PAISE_PRICES = [39.95, 12.49, 87.5, 149.99, 0.99, 33.33, 2.5, 0.5];

function rng(seed: number) {
  let s = seed >>> 0;
  const next = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  return { next, pick: <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)] };
}

interface Run { ok: number; mismatches: string[]; otherErrors: string[] }

/**
 * Builds `cases` random carts, computes the client total, and sends each to pos_checkout.
 * `settingsOverride` changes what the client believes the settings are (used for CT-PAR-04).
 */
async function runCarts(t: TestDb, user: UserKey, options: {
  seed: number; cases: number; discounts: number[]; products: (p: any) => boolean;
  withAddOns?: boolean; settingsOverride?: (s: any) => any;
}): Promise<Run> {
  await t.as(user);
  const ws = await t.one('public.get_register_workspace($1,$2)', [ids.outlet, 'counter']);
  const settings = options.settingsOverride ? options.settingsOverride(ws.settings) : ws.settings;
  const groups = new Map<string, any>(ws.addOnGroups.map((g: any) => [g.id, g]));
  const products = ws.products.filter((p: any) => p.isAvailable && p.price > 0 && options.products(p));
  assert.ok(products.length > 0, 'no products match the filter');
  const { next, pick } = rng(options.seed);
  const run: Run = { ok: 0, mismatches: [], otherErrors: [] };

  for (let i = 0; i < options.cases; i++) {
    const lines = Array.from({ length: 1 + Math.floor(next() * 4) }, () => {
      const product = pick(products);
      const addOns: { id: string; name: string; price: number }[] = [];
      if (options.withAddOns) {
        for (const groupId of product.addOnGroupIds ?? []) {
          const group = groups.get(groupId);
          const count = Math.min(group.maxSelect, Math.floor(next() * (group.maxSelect + 1)));
          const available = group.items.filter((item: any) => item.isAvailable);
          for (const item of available.slice(0, count)) addOns.push({ id: item.id, name: item.name, price: item.price });
        }
      }
      return { product, quantity: pick([1, 1, 2, 3, 7]), addOns };
    });
    const discountPercent = pick(options.discounts);
    const cart = lines.map((l) => cartLine(l.product, l.quantity, l.addOns));
    const client = calculateCheckoutTotals(cart as any, discountPercent, settings, settings.stateCode);
    const request = {
      id: crypto.randomUUID(), orderType: 'takeaway', paymentMode: 'cash', discountPercent,
      expectedTotal: client.grandTotal, cashTendered: client.grandTotal + 1000,
      items: lines.map((l) => ({ productId: l.product.id, quantity: l.quantity, addOns: l.addOns.map((a) => a.id) })),
    };
    try {
      await t.one('public.pos_checkout($1,$2)', [request, ids.outlet]);
      run.ok++;
    } catch (error: any) {
      const cartText = `${discountPercent}% off ${lines.map((l) => `${l.quantity}x${l.product.price}`
        + (l.addOns.length ? `+[${l.addOns.map((a) => a.price).join(',')}]` : '')).join(' + ')} -> client ${client.grandTotal}`;
      if (/prices or taxes changed/.test(error.message)) run.mismatches.push(cartText);
      else run.otherErrors.push(`${error.message} (${cartText})`);
    }
  }
  return run;
}

function assertAllAgree(run: Run) {
  assert.deepEqual(run.otherErrors, [], 'unexpected checkout errors');
  assert.deepEqual(run.mismatches.slice(0, 5), [], `${run.mismatches.length} of ${run.ok + run.mismatches.length} carts disagree`);
}

describe('CT-PAR checkout totals agree between browser and database', () => {
  let base: TestDb;
  const isPaise = (p: any) => p.name.startsWith('QA Paise');
  const isWholeWithoutAddOns = (p: any) => Number.isInteger(p.price) && !p.addOnGroupIds?.length;

  before(async () => {
    base = await createTestDatabase();
    await base.as('manager');
    const ws = await base.one('public.get_register_workspace($1,$2)', [ids.outlet, 'counter']);
    for (const price of PAISE_PRICES) {
      await base.one('public.pos_catalog($1,$2,$3)', ['product', { name: `QA Paise ${price}`, price, categoryId: ws.categories[0].id }, ids.outlet]);
    }
    await base.as(null);
  });
  after(() => base.close());

  test('CT-PAR-01a whole-rupee prices, whole discounts, rupee rounding', async () => {
    const t = await base.fresh();
    try {
      assertAllAgree(await runCarts(t, 'manager', { seed: 1, cases: 200, discounts: WHOLE_DISCOUNTS, products: isWholeWithoutAddOns }));
    } finally { await t.close(); }
  });

  test('CT-PAR-01b paise prices, no discount, rupee rounding', async () => {
    const t = await base.fresh();
    try {
      assertAllAgree(await runCarts(t, 'manager', { seed: 2, cases: 200, discounts: [0], products: isPaise }));
    } finally { await t.close(); }
  });

  test('CT-PAR-01c paise prices, no discount, no rounding', async () => {
    const t = await base.fresh();
    try {
      await t.as('owner');
      await t.one('public.update_pos_preferences($1,$2)', [{ roundingStrategy: 'none' }, ids.outlet]);
      assertAllAgree(await runCarts(t, 'owner', { seed: 3, cases: 200, discounts: [0], products: isPaise }));
    } finally { await t.close(); }
  });

  test('CT-PAR-01d paise prices with a discount, rupee rounding', async () => {
    const t = await base.fresh();
    try {
      assertAllAgree(await runCarts(t, 'manager', { seed: 4, cases: 500, discounts: WHOLE_DISCOUNTS, products: isPaise }));
    } finally { await t.close(); }
  });

  test('CT-PAR-01e paise prices with a discount, no rounding', async () => {
    const t = await base.fresh();
    try {
      await t.as('owner');
      await t.one('public.update_pos_preferences($1,$2)', [{ roundingStrategy: 'none' }, ids.outlet]);
      assertAllAgree(await runCarts(t, 'owner', { seed: 5, cases: 500, discounts: WHOLE_DISCOUNTS, products: isPaise }));
    } finally { await t.close(); }
  });

  test('CT-PAR-02 lines with add-ons, whole discounts', async () => {
    const t = await base.fresh();
    try {
      const run = await runCarts(t, 'manager', {
        seed: 6, cases: 200, discounts: WHOLE_DISCOUNTS, withAddOns: true,
        products: (p) => Number.isInteger(p.price) && p.addOnGroupIds?.length > 0,
      });
      assertAllAgree(run);
    } finally { await t.close(); }
  });

  test('CT-PAR-03 GST off: total is the discounted subtotal, never rounded', async () => {
    const t = await base.fresh();
    try {
      await t.as('owner');
      await t.one('public.update_pos_preferences($1,$2)', [{ isGstEnabled: false }, ids.outlet]);
      const ws = await t.one('public.get_register_workspace($1,$2)', [ids.outlet, 'counter']);
      assert.equal(ws.settings.isGstEnabled, false);
      const product = ws.products.find(isPaise);
      const totals = calculateCheckoutTotals([cartLine(product, 1)] as any, 0, ws.settings, ws.settings.stateCode);
      assert.equal(totals.grandTotal, product.price);
      assert.equal(totals.roundingAdjustment, 0);
      assertAllAgree(await runCarts(t, 'owner', { seed: 7, cases: 200, discounts: [0], products: isPaise }));
    } finally { await t.close(); }
  });

  // Finding 1, first cause: the browser summed paise prices as floats, so 12.49 + 2 x 33.33
  // came to 79.14999... and 10% of it rounded to 7.91, where the database gets 79.15 and 7.92.
  test('CT-PAR-03b GST off, paise prices with a discount', async () => {
    const t = await base.fresh();
    try {
      await t.as('owner');
      await t.one('public.update_pos_preferences($1,$2)', [{ isGstEnabled: false }, ids.outlet]);
      const ws = await t.one('public.get_register_workspace($1,$2)', [ids.outlet, 'counter']);
      const byPrice = (price: number) => ws.products.find((p: any) => isPaise(p) && p.price === price);
      const cart = [cartLine(byPrice(12.49), 1), cartLine(byPrice(33.33), 2)];
      const client = calculateCheckoutTotals(cart as any, 10, ws.settings, ws.settings.stateCode);
      assert.equal(client.grandTotal, 71.23, 'database total for this cart is 79.15 - 7.92 = 71.23');
      assertAllAgree(await runCarts(t, 'owner', { seed: 7, cases: 200, discounts: [10, 25], products: isPaise }));
    } finally { await t.close(); }
  });

  // Finding 1, second cause: the database divided before multiplying, so a line's share of the
  // discount that is exactly half a paisa (2.50 / 3.00 x 0.99 = 0.825) came out as 0.82499...
  // and rounded down. Both sides now give 0.83 + 0.17 = 1.00, so the total is 2.00.
  test('CT-PAR-03c a discount share of exactly half a paisa rounds up on both sides', async () => {
    const t = await base.fresh();
    try {
      await t.as('owner');
      await t.one('public.update_pos_preferences($1,$2)', [{ isGstEnabled: false }, ids.outlet]);
      const ws = await t.one('public.get_register_workspace($1,$2)', [ids.outlet, 'counter']);
      const byPrice = (price: number) => ws.products.find((p: any) => isPaise(p) && p.price === price);
      const lines = [{ product: byPrice(2.5), quantity: 1 }, { product: byPrice(0.5), quantity: 1 }];
      const client = calculateCheckoutTotals(lines.map((l) => cartLine(l.product, l.quantity)) as any, 33, ws.settings);
      assert.equal(client.discountTotal, 1);
      assert.equal(client.grandTotal, 2);
      const order = await t.one('public.pos_checkout($1,$2)', [{
        id: crypto.randomUUID(), orderType: 'takeaway', paymentMode: 'cash', discountPercent: 33,
        expectedTotal: client.grandTotal, cashTendered: 10,
        items: lines.map((l) => ({ productId: l.product.id, quantity: l.quantity, addOns: [] })),
      }, ids.outlet]);
      assert.equal(Number(order.discount), 1);
      assert.equal(Number(order.total), 2);
    } finally { await t.close(); }
  });

  test('CT-PAR-04 roundingStrategy missing: both sides round to the rupee', async () => {
    const t = await base.fresh();
    try {
      // The database column is NOT NULL and defaults to round_half_up, so only the client copy
      // of the settings can lack the key (for example a workspace cached by an older build).
      await t.as('manager');
      const ws = await t.one('public.get_register_workspace($1,$2)', [ids.outlet, 'counter']);
      assert.equal(ws.settings.roundingStrategy, 'round_half_up');
      // ...and the client falls back the same way when the key is absent.
      const run = await runCarts(t, 'manager', {
        seed: 8, cases: 100, discounts: [0], products: isPaise,
        settingsOverride: ({ roundingStrategy: _dropped, ...rest }) => rest,
      });
      assertAllAgree(run);
    } finally { await t.close(); }
  });

  test('CT-PAR-05 role permissions in the database match DEFAULT_ROLE_PERMISSIONS', async () => {
    const rows = await base.rows<{ code: string; permissions: string[] }>(`
      SELECT r.code, coalesce(array_agg(p.code ORDER BY p.code) FILTER (WHERE p.code IS NOT NULL), '{}') AS permissions
      FROM public.roles r
      LEFT JOIN public.role_permissions rp ON rp.role_id = r.id
      LEFT JOIN public.permissions p ON p.id = rp.permission_id
      WHERE r.tenant_id IS NULL AND r.code IN ('owner', 'manager', 'cashier', 'kitchen')
      GROUP BY r.code`);
    assert.equal(rows.length, 4);
    for (const row of rows) {
      assert.deepEqual(row.permissions, [...DEFAULT_ROLE_PERMISSIONS[row.code]].sort(), `role ${row.code}`);
    }
  });
});

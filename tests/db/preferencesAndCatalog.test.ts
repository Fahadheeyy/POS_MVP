// CT-PREF: update_pos_preferences (permissions, GST consistency, limits).
// CT-CAT: pos_catalog (permissions, prices, tenant-level rows, modifiers).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase, ids, type TestDb, type UserKey } from '../helpers/db';

const VALID_GSTIN = '29AABCS1429B1Z8';

async function rejects(promise: Promise<unknown>, message: RegExp, code?: string) {
  await assert.rejects(promise, (error: any) => {
    assert.match(error.message, message);
    if (code) assert.equal(error.code, code);
    return true;
  });
}

async function save(t: TestDb, user: UserKey, settings: unknown, outlet: string = ids.outlet) {
  await t.as(user);
  return t.one('public.update_pos_preferences($1,$2)', [settings, outlet]);
}

async function settingsOf(t: TestDb, outlet: string = ids.outlet) {
  await t.as(null);
  return t.one('public.pos_outlet_settings($1)', [outlet]);
}

async function catalog(t: TestDb, user: UserKey, action: string, item: unknown, outlet: string = ids.outlet) {
  await t.as(user);
  return t.one('public.pos_catalog($1,$2,$3)', [action, item, outlet]);
}

describe('CT-PREF update_pos_preferences', () => {
  let base: TestDb;
  before(async () => {
    base = await createTestDatabase();
    await base.as(null);
  });
  after(() => base.close());

  test('CT-PREF-01 cashier calls it', async () => {
    const t = await base.fresh();
    try {
      for (const user of ['cashier', 'kitchen', 'stranger'] as const) {
        await rejects(save(t, user, { storeName: 'Hijacked' }), /Outlet settings permission required/, '42501');
      }
      assert.notEqual((await settingsOf(t)).storeName, 'Hijacked');
    } finally { await t.close(); }
  });

  test('CT-PREF-02 manager changes a tax field', async () => {
    const t = await base.fresh();
    try {
      const before = await settingsOf(t);
      const changes = [
        { gstRate: 12 }, { gstin: '29AABCS1429B1Z9' }, { isGstEnabled: false },
        { roundingStrategy: 'none' }, { stateCode: '27' },
      ];
      for (const change of changes) {
        await rejects(save(t, 'manager', { storeName: 'Renamed', ...change }), /Tax configuration permission required/, '42501');
      }
      assert.deepEqual(await settingsOf(t), before, 'nothing was saved');
    } finally { await t.close(); }
  });

  test('CT-PREF-03 owner sets a GSTIN that fails the pattern or does not match the state', async () => {
    const t = await base.fresh();
    try {
      for (const gstin of ['29AABCS1429B1X8', 'ABC', '29aabcs1429b1z8', '27AABCS1429B1Z8', '']) {
        await rejects(save(t, 'owner', { gstin }), /GST registration, tax rate, and outlet state must agree/);
      }
      // A state that disagrees with the saved GSTIN.
      await rejects(save(t, 'owner', { stateCode: '27' }), /must agree/);
      // Control: GSTIN and state changed together.
      await save(t, 'owner', { gstin: '27AABCS1429B1Z8', stateCode: '27' });
      const after = await settingsOf(t);
      assert.equal(after.gstin, '27AABCS1429B1Z8');
      assert.equal(after.stateCode, '27');
    } finally { await t.close(); }
  });

  test('CT-PREF-04 rate -1 and 101; KDS target 0 and 181', async () => {
    const t = await base.fresh();
    try {
      for (const gstRate of [-1, 101]) {
        await rejects(save(t, 'owner', { gstRate }), /must agree/, undefined);
      }
      for (const kdsTargetMinutes of [0, 181, -5]) {
        await rejects(save(t, 'owner', { kdsTargetMinutes }), /Kitchen target must be between 1 and 180 minutes/);
      }
      await save(t, 'owner', { kdsTargetMinutes: 180, gstRate: 100 });
      await save(t, 'manager', { kdsTargetMinutes: 1 });
      const after = await settingsOf(t);
      assert.equal(after.kdsTargetMinutes, 1);
      assert.equal(after.gstRate, 100);
    } finally { await t.close(); }
  });

  // The rate is range-checked only while GST is on, so an out-of-range rate can be stored while it is off.
  // Turning GST back on with that rate is then refused, so it can never reach a sale.
  test('CT-PREF-04b (pins current behaviour) rate 101 is accepted while GST is off', async () => {
    const t = await base.fresh();
    try {
      await save(t, 'owner', { isGstEnabled: false });
      await save(t, 'owner', { gstRate: 101 });
      assert.equal((await settingsOf(t)).gstRate, 101);
      await rejects(save(t, 'owner', { isGstEnabled: true }), /must agree/);
    } finally { await t.close(); }
  });

  test('CT-PREF-05 unknown keys are dropped silently; the others are saved', async () => {
    const t = await base.fresh();
    try {
      await save(t, 'manager', { receiptFooter: 'See you soon', role: 'owner', effectivePermissions: ['tax.manage'], __proto__x: 1 });
      const after = await settingsOf(t);
      assert.equal(after.receiptFooter, 'See you soon');
      const stored = await t.one('(SELECT settings FROM public.pos_preferences WHERE outlet_id = $1)', [ids.outlet]);
      assert.deepEqual(stored, { receiptFooter: 'See you soon' });
    } finally { await t.close(); }
  });

  test('CT-PREF-06 payload over 24,000 characters', async () => {
    const t = await base.fresh();
    try {
      await rejects(save(t, 'owner', { receiptFooter: 'x'.repeat(24_000) }), /Invalid outlet settings/);
      // Parameters are passed as JSON text, so these are a JSON array, string and number.
      for (const notAnObject of ['[1,2]', '"text"', '5', 'null']) {
        await rejects(save(t, 'owner', notAnObject), /Invalid outlet settings/);
      }
      await save(t, 'owner', { receiptFooter: 'x'.repeat(23_000) });
    } finally { await t.close(); }
  });

  test('CT-PREF-07 empty name; 121-character name', async () => {
    const t = await base.fresh();
    try {
      for (const storeName of ['', '   ', 'n'.repeat(121), null]) {
        await rejects(save(t, 'owner', { storeName }), /Enter an outlet name/);
      }
      await save(t, 'owner', { storeName: 'n'.repeat(120) });
      assert.equal(await t.one('(SELECT name FROM public.outlets WHERE id = $1)', [ids.outlet]), 'n'.repeat(120));
    } finally { await t.close(); }
  });

  test('CT-PREF-08 manager changes only the outlet name while GST is on with a valid GSTIN', async () => {
    const t = await base.fresh();
    try {
      const before = await settingsOf(t);
      assert.equal(before.isGstEnabled, true);
      assert.equal(before.gstin, VALID_GSTIN);
      await save(t, 'manager', { storeName: 'Indiranagar Express' });
      assert.equal(await t.one('(SELECT name FROM public.outlets WHERE id = $1)', [ids.outlet]), 'Indiranagar Express');
      // The settings screen sends every field back; unchanged tax fields do not need tax.manage.
      await t.as('manager');
      const ws = await t.one('public.get_register_workspace($1,$2)', [ids.outlet, 'counter']);
      await save(t, 'manager', { ...ws.settings, storeName: 'Indiranagar Flagship' });
      const after = await settingsOf(t);
      assert.equal(after.storeName, 'Indiranagar Flagship');
      assert.equal(after.gstin, VALID_GSTIN);
      assert.equal(after.isGstEnabled, true);
    } finally { await t.close(); }
  });
});

describe('CT-CAT pos_catalog', () => {
  let base: TestDb;
  let categoryId: string;
  let productId: string;
  let groupId: string;
  let optionId: string;

  before(async () => {
    base = await createTestDatabase({ secondTenant: true });
    await base.as(null);
    categoryId = await base.one("(SELECT id FROM public.categories WHERE outlet_id = $1 AND is_active ORDER BY display_order LIMIT 1)", [ids.outlet]);
    productId = await base.one('(SELECT id FROM public.products WHERE outlet_id = $1 AND is_active ORDER BY display_order LIMIT 1)', [ids.outlet]);
    groupId = await base.one('(SELECT id FROM public.modifier_groups WHERE outlet_id = $1 AND is_active LIMIT 1)', [ids.outlet]);
    optionId = await base.one('(SELECT id FROM public.modifier_options WHERE group_id = $1 AND is_active LIMIT 1)', [groupId]);
  });
  after(() => base.close());

  test('CT-CAT-01 cashier: product, group, modifier', async () => {
    const t = await base.fresh();
    try {
      const calls: [string, unknown][] = [
        ['product', { name: 'Free Lunch', price: 0, categoryId }],
        ['product', { id: productId, price: 1 }],
        ['group', { name: 'Sauces', minSelect: 0, maxSelect: 2 }],
        ['modifier', { groupId, name: 'Gold flakes', price: 0 }],
        ['remove_modifier', { groupId, id: optionId }],
        ['availability', { id: productId, isAvailable: false }],
      ];
      for (const [action, item] of calls) {
        await rejects(catalog(t, 'cashier', action, item), /Catalog permission required/, '42501');
      }
      await t.as(null);
      assert.equal(await t.one('(SELECT is_active FROM public.products WHERE id = $1)', [productId]), true);
    } finally { await t.close(); }
  });

  test('CT-CAT-02 kitchen: availability allowed, product edit refused', async () => {
    const t = await base.fresh();
    try {
      await catalog(t, 'kitchen', 'availability', { id: productId, isAvailable: false });
      await t.as(null);
      assert.equal(await t.one('(SELECT is_active FROM public.products WHERE id = $1)', [productId]), false);
      await catalog(t, 'kitchen', 'availability', { id: productId, isAvailable: true });
      await t.as(null);
      assert.equal(await t.one('(SELECT is_active FROM public.products WHERE id = $1)', [productId]), true);
      const before = await t.one('(SELECT price FROM public.products WHERE id = $1)', [productId]);
      for (const [action, item] of [
        ['product', { id: productId, price: 1, isAvailable: false }],
        ['product', { name: 'Kitchen special', price: 10, categoryId }],
        ['group', { name: 'Kitchen group', minSelect: 0, maxSelect: 1 }],
        ['modifier', { groupId, name: 'Extra', price: 5 }],
      ] as const) {
        await rejects(catalog(t, 'kitchen', action, item), /Catalog permission required/, '42501');
      }
      await t.as(null);
      assert.equal(await t.one('(SELECT price FROM public.products WHERE id = $1)', [productId]), before);
    } finally { await t.close(); }
  });

  test('CT-CAT-03 price -1 and 100,000,001', async () => {
    const t = await base.fresh();
    try {
      for (const price of [-1, 100_000_001]) {
        await rejects(catalog(t, 'manager', 'product', { name: 'Bad price', price, categoryId }), /Enter a valid price/);
        await rejects(catalog(t, 'manager', 'product', { id: productId, price }), /Enter a valid price/);
        await rejects(catalog(t, 'manager', 'modifier', { groupId, name: 'Bad', price }), /Enter a valid price/);
      }
      await catalog(t, 'manager', 'product', { name: 'Most expensive', price: 99_999_999.99, categoryId });
      await catalog(t, 'manager', 'product', { name: 'Free water', price: 0, categoryId });
      await t.as(null);
      assert.equal(await t.one("(SELECT count(*)::int FROM public.products WHERE name IN ('Most expensive','Free water'))"), 2);
    } finally { await t.close(); }
  });

  // pos_catalog accepts prices up to 100,000,000 but products.price and modifier_options.price_delta are
  // NUMERIC(10,2) (max 99,999,999.99), so the top of the accepted range fails with a raw 22003 overflow.
  test('CT-CAT-03b price of exactly 100,000,000 is saved or refused with "Enter a valid price"', {
    todo: 'NEW: 00015_pos_catalog.sql:23 allows 100000000 but NUMERIC(10,2) columns (00003:30,63) overflow',
  }, async () => {
    const t = await base.fresh();
    try {
      for (const [action, item] of [
        ['product', { name: 'Top of range', price: 100_000_000, categoryId }],
        ['modifier', { groupId, name: 'Top of range', price: 100_000_000 }],
      ] as const) {
        try {
          await catalog(t, 'manager', action, item);
        } catch (error: any) {
          assert.match(error.message, /Enter a valid price/, `${action}: ${error.code} ${error.message}`);
        }
      }
    } finally { await t.close(); }
  });

  test('CT-CAT-04 edit a tenant-wide product', async () => {
    const t = await base.fresh();
    try {
      const tenantWide = crypto.randomUUID();
      await t.rows(
        `INSERT INTO public.products (id, tenant_id, outlet_id, category_id, name, price) VALUES ($1, $2, NULL, $3, 'Tenant chai', 40)`,
        [tenantWide, ids.tenant, categoryId],
      );
      for (const [user, action, item] of [
        ['manager', 'product', { id: tenantWide, price: 1 }],
        ['owner', 'product', { id: tenantWide, name: 'Renamed' }],
        ['manager', 'availability', { id: tenantWide, isAvailable: false }],
        ['kitchen', 'availability', { id: tenantWide, isAvailable: false }],
        // Another tenant's product is refused the same way.
        ['manager', 'product', { id: ids.productB, price: 1 }],
      ] as const) {
        await rejects(catalog(t, user, action, item), /This item is managed at tenant level or is unavailable/);
      }
      await t.as(null);
      assert.deepEqual(
        await t.rows('SELECT name, price::float AS price, is_active FROM public.products WHERE id = $1', [tenantWide]),
        [{ name: 'Tenant chai', price: 40, is_active: true }],
      );
    } finally { await t.close(); }
  });

  test('CT-CAT-05 group with min 31, or max below min', async () => {
    const t = await base.fresh();
    try {
      for (const item of [
        { name: 'Too many', minSelect: 31, maxSelect: 31 },
        { name: 'Upside down', minSelect: 2, maxSelect: 1 },
        { name: 'Negative', minSelect: -1, maxSelect: 1 },
        { name: 'Max too high', minSelect: 0, maxSelect: 31 },
        { name: '   ', minSelect: 0, maxSelect: 1 },
      ]) {
        await rejects(catalog(t, 'manager', 'group', item), /Enter a group name and valid selection limits/);
      }
      await catalog(t, 'manager', 'group', { name: 'Edge', minSelect: 30, maxSelect: 30 });
      await t.as(null);
      assert.deepEqual(
        await t.rows("SELECT min_selection, max_selection, is_required FROM public.modifier_groups WHERE name = 'Edge'"),
        [{ min_selection: 30, max_selection: 30, is_required: true }],
      );
    } finally { await t.close(); }
  });

  test('CT-CAT-06 category from another tenant', async () => {
    const t = await base.fresh();
    try {
      const outlet2Category = await t.one('(SELECT id FROM public.categories WHERE outlet_id = $1 LIMIT 1)', [ids.outlet2]);
      for (const foreign of [ids.categoryB, outlet2Category, crypto.randomUUID()]) {
        await rejects(catalog(t, 'manager', 'product', { name: 'Smuggled', price: 10, categoryId: foreign }), /Choose an available category/);
        await rejects(catalog(t, 'manager', 'product', { id: productId, categoryId: foreign }), /Choose an available category/);
      }
      await t.as(null);
      assert.equal(await t.one("(SELECT count(*)::int FROM public.products WHERE name = 'Smuggled')"), 0);
    } finally { await t.close(); }
  });

  test('CT-CAT-07 remove a modifier: marked inactive, not deleted', async () => {
    const t = await base.fresh();
    try {
      await catalog(t, 'manager', 'remove_modifier', { groupId, id: optionId });
      await t.as(null);
      assert.deepEqual(await t.rows('SELECT is_active FROM public.modifier_options WHERE id = $1', [optionId]), [{ is_active: false }]);
      await t.as('manager');
      const ws = await t.one('public.get_register_workspace($1,$2)', [ids.outlet, 'counter']);
      const item = ws.addOnGroups.find((g: any) => g.id === groupId).items.find((i: any) => i.id === optionId);
      assert.equal(item.isAvailable, false, 'still listed, shown as unavailable');
    } finally { await t.close(); }
  });

  test('CT-CAT-08 unknown action', async () => {
    const t = await base.fresh();
    try {
      for (const action of ['delete', 'PRODUCT', '']) {
        await rejects(catalog(t, 'manager', action, { id: productId }), /Unknown catalog action/);
      }
    } finally { await t.close(); }
  });
});

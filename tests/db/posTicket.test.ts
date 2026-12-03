// CT-TKT: pos_ticket (supabase/migrations/00013_pos_ticket_refund.sql) and
// pos_set_ticket_item_ready (supabase/migrations/00022_kitchen_item_readiness.sql).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase, ids, type TestDb, type UserKey } from '../helpers/db';
import { OUTLET2_PRODUCT, PRODUCT, PRODUCT2, addOutlet2Product, checkout, inspect, rejects, ticketOf } from './posFlows';

describe('CT-TKT pos_ticket and pos_set_ticket_item_ready', () => {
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

  /** A two-line sale at outlet A; returns its ticket id and item ids. */
  async function sale(t: TestDb, lines = [{ productId: PRODUCT }, { productId: PRODUCT2 }]) {
    const order = await checkout(t, 'cashier', { lines });
    const ticket = await ticketOf(t, order.id);
    return { order: order.id, ticket: ticket.id as string, items: ticket.pos_snapshot.items.map((i: any) => i.id as string) };
  }

  async function act(t: TestDb, ticket: string, action: string, value: string | null = null, user: UserKey = 'kitchen', outlet = ids.outlet) {
    await t.as(user);
    await t.one('public.pos_ticket($1,$2,$3,$4)', [ticket, action, value, outlet]);
  }

  async function tick(t: TestDb, ticket: string, item: string, ready: boolean, user: UserKey = 'kitchen') {
    await t.as(user);
    await t.one('public.pos_set_ticket_item_ready($1,$2,$3,$4)', [ticket, item, ready, ids.outlet]);
  }

  /** Ticket and order state, read as the database owner. */
  async function state(t: TestDb, ticket: string) {
    const [row] = await inspect(t, `SELECT k.status AS ticket, k.priority, k.completed_at, k.pos_snapshot AS snapshot,
                                           o.status AS "order", o.completed_at AS order_completed_at
                                    FROM public.kds_tickets k JOIN public.orders o ON o.id = k.order_id WHERE k.id = $1`, [ticket]);
    const items = await inspect(t, 'SELECT id, status FROM public.kds_ticket_items WHERE ticket_id = $1', [ticket]);
    return {
      ...row,
      display: row.snapshot.status as string,
      ready: row.snapshot.items.map((i: any) => i.isReady) as boolean[],
      itemStatus: Object.fromEntries(items.map((i) => [i.id, i.status])) as Record<string, string>,
    };
  }

  test('CT-TKT-01 advance three times', () => withDb(async (t) => {
    const { ticket, items } = await sale(t);
    const steps = [
      { display: 'cooking', ticket: 'preparing', order: 'preparing', itemStatus: 'pending' },
      { display: 'ready', ticket: 'ready', order: 'ready', itemStatus: 'ready' },
      { display: 'bumped', ticket: 'delivered', order: 'completed', itemStatus: 'delivered' },
    ];
    assert.equal((await state(t, ticket)).display, 'new');
    for (const step of steps) {
      await act(t, ticket, 'advance');
      const s = await state(t, ticket);
      assert.deepEqual(
        { display: s.display, ticket: s.ticket, order: s.order, itemStatus: s.itemStatus[items[0]] },
        step,
      );
    }
    const s = await state(t, ticket);
    assert.ok(s.completed_at && s.order_completed_at, 'completion times set');
    assert.deepEqual(s.ready, [true, true]);
    assert.ok(s.snapshot.bumpedAt);
  }));

  test('CT-TKT-02 advance with an out-of-date expected status', () => withDb(async (t) => {
    const { ticket } = await sale(t);
    const before = await state(t, ticket);
    await act(t, ticket, 'advance', 'cooking'); // the ticket is still "new"
    const after = await state(t, ticket);
    assert.deepEqual(after, before);
    await act(t, ticket, 'advance', 'new');
    assert.equal((await state(t, ticket)).display, 'cooking');
  }));

  test('CT-TKT-03 status served', () => withDb(async (t) => {
    const { ticket } = await sale(t);
    await t.as('kitchen');
    await rejects(t.one('public.pos_ticket($1,$2,$3,$4)', [ticket, 'status', 'served', ids.outlet]), /^Invalid ticket status$/);
    await rejects(t.one('public.pos_ticket($1,$2,$3,$4)', [ticket, 'status', null, ids.outlet]), /^Invalid ticket status$/);
    assert.equal((await state(t, ticket)).display, 'new');
  }));

  test('CT-TKT-04 recall a bumped ticket; recall a cooking ticket', () => withDb(async (t) => {
    const bumped = await sale(t);
    await act(t, bumped.ticket, 'status', 'bumped');
    await act(t, bumped.ticket, 'recall');
    const s = await state(t, bumped.ticket);
    assert.deepEqual({ display: s.display, ticket: s.ticket, order: s.order }, { display: 'ready', ticket: 'ready', order: 'ready' });
    assert.equal(s.completed_at, null);

    const cooking = await sale(t);
    await act(t, cooking.ticket, 'advance');
    await act(t, cooking.ticket, 'recall');
    const c = await state(t, cooking.ticket);
    assert.deepEqual({ display: c.display, ticket: c.ticket, order: c.order }, { display: 'cooking', ticket: 'preparing', order: 'preparing' });
  }));

  test('CT-TKT-05 set to new', () => withDb(async (t) => {
    const { ticket, items } = await sale(t);
    await act(t, ticket, 'status', 'ready');
    assert.deepEqual((await state(t, ticket)).ready, [true, true]);
    await act(t, ticket, 'status', 'new');
    const s = await state(t, ticket);
    assert.equal(s.display, 'new');
    assert.equal(s.ticket, 'pending');
    assert.deepEqual(s.ready, [false, false]);
    assert.deepEqual(items.map((i: string) => s.itemStatus[i]), ['pending', 'pending']);
  }));

  test('CT-TKT-06 rush on and off', () => withDb(async (t) => {
    const { ticket } = await sale(t);
    await act(t, ticket, 'rush', 'true');
    let s = await state(t, ticket);
    assert.equal(s.priority, 'urgent');
    assert.equal(s.snapshot.isRush, true);
    await act(t, ticket, 'rush', 'false');
    s = await state(t, ticket);
    assert.equal(s.priority, 'normal');
    assert.equal(s.snapshot.isRush, false);
  }));

  test('CT-TKT-07 note of 600 characters', () => withDb(async (t) => {
    const { ticket } = await sale(t);
    await act(t, ticket, 'note', 'n'.repeat(600));
    assert.equal((await state(t, ticket)).snapshot.prepNote, 'n'.repeat(500));
  }));

  test('CT-TKT-08 cancelled ticket; ticket from another outlet', () => withDb(async (t) => {
    const refunded = await sale(t);
    await t.as('manager');
    await t.one('public.pos_refund($1,$2,$3,$4,$5)', [refunded.order, 'Customer left', null, ids.outlet, true]);
    assert.equal((await state(t, refunded.ticket)).ticket, 'cancelled');
    await t.as('kitchen');
    await rejects(t.one('public.pos_ticket($1,$2,$3,$4)', [refunded.ticket, 'advance', null, ids.outlet]), /^Ticket is no longer active$/);

    const order = await checkout(t, 'cashier', { outlet: ids.outlet2, lines: [{ productId: OUTLET2_PRODUCT }] });
    const other = await ticketOf(t, order.id);
    for (const user of ['kitchen', 'manager'] as const) {
      await t.as(user);
      await rejects(t.one('public.pos_ticket($1,$2,$3,$4)', [other.id, 'advance', null, ids.outlet]), /^Ticket is no longer active$/);
    }
    assert.equal((await state(t, other.id)).display, 'new');
  }));

  test('CT-TKT-09 cashier calls it', () => withDb(async (t) => {
    const { ticket, items } = await sale(t);
    await t.as('cashier');
    await rejects(t.one('public.pos_ticket($1,$2,$3,$4)', [ticket, 'advance', null, ids.outlet]), /^Kitchen access required$/, '42501');
    await rejects(t.one('public.pos_set_ticket_item_ready($1,$2,$3,$4)', [ticket, items[0], true, ids.outlet]), /^Kitchen access required$/, '42501');
    assert.equal((await state(t, ticket)).display, 'new');
  }));

  test('CT-TKT-10 bump a ticket whose order was refunded', () => withDb(async (t) => {
    const { order, ticket } = await sale(t);
    await act(t, ticket, 'status', 'ready');
    await t.as('manager');
    await t.one('public.pos_refund($1,$2,$3,$4,$5)', [order, 'Customer left', null, ids.outlet, false]);
    // pos_refund cancels the ticket, so the bump itself is refused...
    await t.as('kitchen');
    await rejects(t.one('public.pos_ticket($1,$2,$3,$4)', [ticket, 'advance', null, ids.outlet]), /^Ticket is no longer active$/);
    assert.equal((await state(t, ticket)).order, 'refunded');
    // ...and if the ticket were still live (data from before refunds cancelled tickets), the
    // order status guard in pos_ticket still keeps the order refunded.
    await inspect(t, "UPDATE public.kds_tickets SET status = 'ready' WHERE id = $1", [ticket]);
    await act(t, ticket, 'advance');
    const s = await state(t, ticket);
    assert.equal(s.display, 'bumped');
    assert.equal(s.order, 'refunded');
    assert.equal(s.order_completed_at, null);
  }));

  test('CT-TKT-11 tick the last item', () => withDb(async (t) => {
    const { ticket, items } = await sale(t);
    await act(t, ticket, 'advance'); // cooking
    await tick(t, ticket, items[0], true);
    let s = await state(t, ticket);
    assert.deepEqual(s.ready, [true, false]);
    assert.equal(s.itemStatus[items[0]], 'ready');
    assert.notEqual(s.ticket, 'ready');
    // Same request again is a no-op (it does not toggle the item back).
    await tick(t, ticket, items[0], true);
    assert.deepEqual((await state(t, ticket)).ready, [true, false]);
    await tick(t, ticket, items[1], true);
    s = await state(t, ticket);
    assert.deepEqual({ display: s.display, ticket: s.ticket, order: s.order }, { display: 'ready', ticket: 'ready', order: 'ready' });
    assert.deepEqual(s.ready, [true, true]);
  }));

  // NEW: on a ticket still in "new", pos_ticket('item') ticks the item and then falls into the
  // `ELSIF target = 'new'` branch (00013_pos_ticket_refund.sql:61-64), which un-ticks every item
  // and resets kds_ticket_items to 'pending'. The KDS "new" column shows the item checklist
  // (features/kds/KDSPage.tsx:330), so a cook's ticks there are silently lost and a multi-item
  // ticket can never reach "ready" by ticking.
  test('CT-TKT-11 tick every item on a ticket that is still new', { todo: 'NEW: ticks on a "new" ticket are reverted by pos_ticket' }, () => withDb(async (t) => {
    const { ticket, items } = await sale(t);
    await tick(t, ticket, items[0], true);
    let s = await state(t, ticket);
    assert.deepEqual(s.ready, [true, false], 'first tick is kept');
    assert.equal(s.itemStatus[items[0]], 'ready');
    await tick(t, ticket, items[1], true);
    s = await state(t, ticket);
    assert.deepEqual({ display: s.display, ticket: s.ticket, order: s.order }, { display: 'ready', ticket: 'ready', order: 'ready' });
  }));

  test('CT-TKT-12 un-tick an item on a ready ticket', () => withDb(async (t) => {
    const { ticket, items } = await sale(t);
    await act(t, ticket, 'advance');
    await act(t, ticket, 'advance');
    assert.equal((await state(t, ticket)).display, 'ready');
    await tick(t, ticket, items[1], false);
    const s = await state(t, ticket);
    assert.deepEqual({ display: s.display, ticket: s.ticket, order: s.order }, { display: 'cooking', ticket: 'preparing', order: 'preparing' });
    assert.deepEqual(s.ready, [true, false]);
    assert.equal(s.itemStatus[items[1]], 'cooking');
  }));

  test('CT-TKT-13 tick an item on a bumped ticket', () => withDb(async (t) => {
    const { ticket, items } = await sale(t);
    await act(t, ticket, 'status', 'bumped');
    await t.as('kitchen');
    await rejects(t.one('public.pos_ticket($1,$2,$3,$4)', [ticket, 'item', items[0], ids.outlet]), /^Recall the ticket before editing items$/);
    // pos_set_ticket_item_ready filters out delivered tickets first, so it reports a different message.
    await rejects(t.one('public.pos_set_ticket_item_ready($1,$2,$3,$4)', [ticket, items[0], false, ids.outlet]), /^Ticket item is no longer active$/);
    assert.equal((await state(t, ticket)).display, 'bumped');
  }));

  test('CT-TKT-14 item ID from another ticket', () => withDb(async (t) => {
    const first = await sale(t);
    const second = await sale(t);
    await t.as('kitchen');
    await rejects(t.one('public.pos_ticket($1,$2,$3,$4)', [first.ticket, 'item', second.items[0], ids.outlet]), /^Ticket item not found$/);
    // pos_set_ticket_item_ready reports the same case as "no longer active".
    await rejects(t.one('public.pos_set_ticket_item_ready($1,$2,$3,$4)', [first.ticket, second.items[0], true, ids.outlet]), /^Ticket item is no longer active$/);
    assert.deepEqual((await state(t, second.ticket)).ready, [false, false]);
    assert.deepEqual((await state(t, first.ticket)).ready, [false, false]);
  }));
});

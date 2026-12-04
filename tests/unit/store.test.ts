// CT-STORE: the Zustand store (store/index.ts) in connected mode with a fake orderService.
// services/orderService.ts is replaced through mock.module; the fake keeps the real
// pendingCheckoutKey / readPendingCheckout / RequestRejected (imported once before the mock is
// registered) and swaps only the `orderService` object for one whose calls each test controls.
// The Supabase browser client is mocked too so nothing in the import graph can reach the network.
import { beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import type { CartItem, KdsTicket, Order, Product, SelectedAddOn, User } from '../../types';
import type { CheckoutRequest, OutletWorkspace } from '../../services/orderService';
import type { OutletAccess } from '../../lib/auth/operationalAccess';

class MemoryStorage {
  private readonly items = new Map<string, string>();
  get length() { return this.items.size; }
  key(index: number) { return [...this.items.keys()][index] ?? null; }
  getItem(key: string) { return this.items.has(key) ? this.items.get(key)! : null; }
  setItem(key: string, value: string) { this.items.set(key, String(value)); }
  removeItem(key: string) { this.items.delete(key); }
  clear() { this.items.clear(); }
}

const storage = new MemoryStorage();
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
Object.defineProperty(globalThis, 'window', {
  value: { localStorage: storage, location: { pathname: '/pos' } },
  configurable: true,
  writable: true,
});

const root = new URL('../../', import.meta.url);
mock.module(new URL('lib/supabase/client.ts', root).href, {
  namedExports: { supabase: { rpc() { throw new Error('The store test must not reach Supabase.'); } } },
});

const real = await import('../../services/orderService.ts');

type CheckoutCall = { outletId: string; request: CheckoutRequest; savedAtCall: string | null };
const fake = {
  checkoutCalls: [] as CheckoutCall[],
  workspaceCalls: [] as string[],
  checkout: (async () => { throw new Error('checkout not configured'); }) as (outletId: string, request: CheckoutRequest) => Promise<Order>,
  workspace: (async () => emptyWorkspace()) as (outletId: string) => Promise<OutletWorkspace>,
};

mock.module(new URL('services/orderService.ts', root).href, {
  namedExports: {
    ...real,
    orderService: {
      checkout(outletId: string, request: CheckoutRequest) {
        const call = { outletId, request, savedAtCall: storage.getItem(real.pendingCheckoutKey(outletId, store().currentUser?.id ?? '')) };
        fake.checkoutCalls.push(call);
        return fake.checkout(outletId, request);
      },
      workspace(outletId: string) {
        fake.workspaceCalls.push(outletId);
        return fake.workspace(outletId);
      },
    },
  },
});

const { useAppStore, activateOutletWorkspace, refreshOutletWorkspace, rehydrateStoreFromStorage } = await import('../../store/index.ts');
const store = () => useAppStore.getState();

// ---------- fixtures ----------

function emptyWorkspace(overrides: Partial<OutletWorkspace> = {}): OutletWorkspace {
  return { settings: {}, categories: [], products: [], addOnGroups: [], orders: [], tickets: [], shifts: [], users: [], ...overrides };
}

function access(outletId = 'outlet-1', userId = 'user-1'): OutletAccess {
  return {
    id: userId, name: 'Priya ' + userId, role: 'cashier', pin: '', avatarInitials: 'PR', title: 'Cashier', active: true,
    effectivePermissions: [], outletId, tenantId: 'tenant-1', stateCode: '29', outletName: 'Outlet ' + outletId, availableOutlets: [],
  };
}

function product(id = 'prod-1', price = 100, categoryId = 'cat-1'): Product {
  return { id, name: 'Item ' + id, categoryId, price, image: '', description: '', station: 'Cold', isAvailable: true, addOnGroupIds: [] };
}

function addOn(id: string, price = 10): SelectedAddOn {
  return { groupId: 'group-1', groupName: 'Extras', item: { id, name: 'Add-on ' + id, price } };
}

function order(id = 'order-1', total = 200): Order {
  return {
    id, orderNumber: 'T-1', type: 'takeaway', customerName: 'Guest', guestCount: 1, items: [], subtotal: total, discount: 0,
    cgst: 0, sgst: 0, tax: 0, total, paymentMode: 'card', paymentStatus: 'paid', status: 'preparing', createdAt: new Date().toISOString(),
  } as Order;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
const KEY = real.pendingCheckoutKey('outlet-1', 'user-1');

/** A fresh connected session for outlet-1 / user-1 with an empty cart. */
function connect(outletId = 'outlet-1', userId = 'user-1') {
  useAppStore.setState({ connectedOutlet: null, currentUser: null });
  activateOutletWorkspace(access(outletId, userId));
}

function savedRecord(id = '7f1c2a4e-9b3d-4c5e-8f6a-1b2c3d4e5f60'): CheckoutRequest {
  const item: CartItem = { cartItemId: 'cart_saved', product: product('prod-saved', 50), quantity: 1, selectedAddOns: [], unitPrice: 50, lineTotal: 50 };
  return {
    id, items: [item], orderType: 'takeaway', customerName: 'Guest', tableNumber: '', guestCount: 1,
    discountPercent: 0, expectedTotal: 50, paymentMode: 'card',
  };
}

beforeEach(() => {
  storage.clear();
  fake.checkoutCalls = [];
  fake.workspaceCalls = [];
  fake.checkout = async () => { throw new Error('checkout not configured'); };
  fake.workspace = async () => emptyWorkspace();
  connect();
});

// ---------- checkout ----------

describe('CT-STORE checkout (connected)', () => {
  test('CT-STORE-01 the saved record is written before the RPC is called', async () => {
    store().addToCart(product('prod-1', 100), 2);
    fake.checkout = async () => order();

    await store().checkout('card', undefined, 'REF-1');

    assert.equal(fake.checkoutCalls.length, 1);
    const { outletId, request, savedAtCall } = fake.checkoutCalls[0];
    assert.equal(outletId, 'outlet-1');
    assert.ok(savedAtCall, 'a record existed when the RPC started');
    assert.deepEqual(JSON.parse(savedAtCall!), JSON.parse(JSON.stringify(request)));
    assert.match(request.id, /^[0-9a-f-]{36}$/);
    assert.equal(request.items.length, 1);
    assert.equal(request.items[0].quantity, 2);
    assert.equal(request.paymentMode, 'card');
    assert.equal(request.paymentReference, 'REF-1');
    assert.equal(request.expectedTotal, 200);
    await flush();
  });

  test('CT-STORE-02 RPC succeeds: record removed, cart cleared, lastCreatedOrder set', async () => {
    store().addToCart(product('prod-1', 100), 2);
    useAppStore.setState({ cartDiscountPercent: 10, customerName: 'Asha', guestCount: 3, tableNumber: 'T2', orderType: 'dine-in' });
    const created = order('order-42', 180);
    fake.checkout = async () => created;

    const result = await store().checkout('card');

    assert.equal(result, created);
    assert.equal(storage.getItem(KEY), null);
    const state = store();
    assert.deepEqual(state.cartItems, []);
    assert.equal(state.lastCreatedOrder, created);
    assert.equal(state.cartDiscountPercent, 0);
    assert.equal(state.customerName, 'Guest');
    assert.equal(state.guestCount, 1);
    assert.equal(state.tableNumber, '');
    assert.equal(state.orderType, 'takeaway');
    await flush();
    assert.deepEqual(fake.workspaceCalls, ['outlet-1'], 'the workspace is refreshed after the sale');
  });

  test('CT-STORE-03 RPC throws RequestRejected: record removed, cart kept', async () => {
    store().addToCart(product('prod-1', 100), 1);
    const cart = store().cartItems;
    const rejection = new real.RequestRejected('Item 1 is not available right now.');
    fake.checkout = async () => { throw rejection; };

    await assert.rejects(Promise.resolve(store().checkout('card')), (error) => error === rejection);

    assert.equal(storage.getItem(KEY), null);
    assert.equal(store().cartItems, cart);
    assert.equal(store().lastCreatedOrder, null);
  });

  // Finding 16: a 101-line cart used to be saved, refused by pos_checkout, and then left behind
  // because the saved-checkout schema (max 100 lines) could not read it back, blocking the register.
  test('CT-STORE-03b a cart over 100 lines is refused before anything is saved or sent', async () => {
    for (let index = 0; index < 101; index += 1) store().addToCart(product('prod-' + index, 10), 1);

    assert.throws(() => store().checkout('card'), /at most 100 different items/);
    assert.equal(storage.getItem(KEY), null, 'nothing saved');
    assert.equal(fake.checkoutCalls.length, 0, 'nothing sent');
    assert.equal(store().cartItems.length, 101, 'cart kept so the cashier can trim it');

    store().removeCartItem(store().cartItems[0].cartItemId);
    fake.checkout = async () => order();
    await store().checkout('card');
    await flush();
    assert.equal(fake.checkoutCalls.length, 1);
    assert.equal(storage.getItem(KEY), null);
  });

  test('CT-STORE-03c a refused sale removes its own saved record even when the schema cannot read it', async () => {
    // A line the saved-checkout schema rejects (product id not a string), standing in for any
    // drift between what the store saves and what readPendingCheckout accepts.
    store().addToCart({ ...product('prod-1', 10), id: 42 as unknown as string }, 1);
    fake.checkout = async () => { throw new real.RequestRejected('Invalid checkout request'); };

    await assert.rejects(Promise.resolve(store().checkout('card')), real.RequestRejected);

    assert.equal(storage.getItem(KEY), null, 'the rejected sale should not stay saved');
    store().removeCartItem(store().cartItems[0].cartItemId);
    store().addToCart(product('prod-2', 10), 1);
    fake.checkout = async () => order();
    await store().checkout('card');
    await flush();
  });

  test('CT-STORE-03d a business customer is sent, saved readably, and cleared after the sale', async () => {
    useAppStore.setState({ settings: { ...store().settings, isGstEnabled: true } });
    store().addToCart(product('prod-1', 100), 1);
    store().setBusinessCustomer({ name: ' Acme Traders ', gstin: '27AAPFU0939F1ZV', address: ' 4 MG Road, Pune ' });
    fake.checkout = async () => order();

    await store().checkout('card');

    const { request, savedAtCall } = fake.checkoutCalls[0];
    assert.equal(request.customerName, 'Acme Traders');
    assert.equal(request.customerGstin, '27AAPFU0939F1ZV');
    assert.equal(request.customerAddress, '4 MG Road, Pune');
    // The saved record must pass the saved-checkout schema, or a retry would be blocked.
    storage.setItem(KEY, savedAtCall!);
    assert.equal(real.readPendingCheckout(storage, KEY)?.customerGstin, '27AAPFU0939F1ZV');
    storage.removeItem(KEY);
    await flush();
    assert.equal(store().businessCustomer, null, 'the next sale starts as a walk-in');
    assert.equal(store().customerName, 'Guest');
  });

  test('CT-STORE-03e a walk-in sale sends no GSTIN; GST-off outlets refuse a business customer', async () => {
    store().addToCart(product('prod-1', 100), 1);
    fake.checkout = async () => order();
    await store().checkout('card');
    assert.equal('customerGstin' in fake.checkoutCalls[0].request, false);
    await flush();

    store().addToCart(product('prod-1', 100), 1);
    store().setBusinessCustomer({ name: 'Acme Traders', gstin: '27AAPFU0939F1ZV', address: 'Pune' });
    useAppStore.setState({ settings: { ...store().settings, isGstEnabled: false } });
    assert.throws(() => store().checkout('card'), /does not issue GST invoices/);
    assert.equal(fake.checkoutCalls.length, 1, 'nothing sent');
    store().setBusinessCustomer(null);
    assert.equal(store().customerName, 'Guest');
  });

  test('CT-STORE-04 RPC throws a network error: record kept, cart kept', async () => {
    store().addToCart(product('prod-1', 100), 1);
    const cart = store().cartItems;
    const network = new Error('Could not save or load the outlet data. Check your session and connection.');
    fake.checkout = async () => { throw network; };

    await assert.rejects(Promise.resolve(store().checkout('card')), (error) => error === network);

    const saved = real.readPendingCheckout(storage, KEY);
    assert.ok(saved);
    assert.equal(saved!.id, fake.checkoutCalls[0].request.id);
    assert.equal(store().cartItems, cart);
  });

  test('CT-STORE-05 a new checkout while a record is saved throws', () => {
    storage.setItem(KEY, JSON.stringify(savedRecord()));
    store().addToCart(product('prod-1', 100), 1);

    assert.throws(() => store().checkout('card'), { message: 'Resume the unfinished checkout first.' });
    assert.equal(fake.checkoutCalls.length, 0);
    assert.deepEqual(JSON.parse(storage.getItem(KEY)!), JSON.parse(JSON.stringify(savedRecord())));
  });

  test('CT-STORE-06 resume with nothing saved throws', () => {
    store().addToCart(product('prod-1', 100), 1);
    assert.throws(() => store().checkout('card', undefined, undefined, true), {
      message: 'Checkout already resolved. Review today’s orders.',
    });
    assert.equal(fake.checkoutCalls.length, 0);
  });

  test('CT-STORE-07 resume re-sends the stored request with the same id', async () => {
    store().addToCart(product('prod-1', 100), 2);
    fake.checkout = async () => { throw new Error('offline'); };
    await assert.rejects(Promise.resolve(store().checkout('card', undefined, 'REF-1')));
    const first = fake.checkoutCalls[0].request;
    const stored = storage.getItem(KEY)!;

    // The cart changes and a different tender is chosen; resume must still send the stored sale.
    store().addToCart(product('prod-2', 30), 1);
    const created = order('order-7', 200);
    fake.checkout = async () => created;
    const result = await store().checkout('cash', 10, undefined, true);

    assert.equal(result, created);
    assert.equal(fake.checkoutCalls.length, 2);
    const resent = fake.checkoutCalls[1].request;
    assert.equal(resent.id, first.id);
    assert.deepEqual(resent, JSON.parse(stored));
    assert.equal(resent.paymentMode, 'card');
    assert.equal(resent.items.length, 1);
    assert.equal(fake.checkoutCalls[1].savedAtCall, stored);
    assert.equal(storage.getItem(KEY), null);
    assert.deepEqual(store().cartItems, []);
    await flush();
  });

  test('CT-STORE-08 empty cart and cash below total give their error messages', () => {
    assert.throws(() => store().checkout('card'), { message: 'Add an item before checkout.' });

    store().addToCart(product('prod-1', 100), 2);
    assert.throws(() => store().checkout('cash', 150), { message: 'Cash tendered must cover the full amount.' });
    assert.throws(() => store().checkout('cash', 199.99), { message: 'Cash tendered must cover the full amount.' });
    assert.throws(() => store().checkout('cash'), { message: 'Cash tendered must cover the full amount.' });
    assert.throws(() => store().checkout('cash', Number.NaN), { message: 'Cash tendered must cover the full amount.' });

    assert.equal(fake.checkoutCalls.length, 0);
    assert.equal(storage.getItem(KEY), null);
    assert.equal(store().cartItems.length, 1);
  });

  for (const [label, next] of [['outlet', access('outlet-2', 'user-1')], ['user', access('outlet-1', 'user-2')]] as const) {
    test(`CT-STORE-09 ${label} changes while the RPC is in flight: the new session's cart is kept`, async () => {
      store().addToCart(product('prod-1', 100), 1);
      const reply = deferred<Order>();
      fake.checkout = () => reply.promise;
      const pending = store().checkout('card');

      activateOutletWorkspace(next);
      store().addToCart(product('prod-9', 40), 1);
      const newCart = store().cartItems;
      reply.resolve(order('order-old'));
      await pending;

      assert.equal(store().cartItems, newCart);
      assert.equal(store().lastCreatedOrder, null);
      assert.equal(storage.getItem(KEY), null, 'the old session’s record is still resolved');
      await flush();
      assert.deepEqual(fake.workspaceCalls, []);
    });
  }
});

// ---------- workspace ----------

describe('CT-STORE workspace', () => {
  test('CT-STORE-10 a slow refresh response that arrives after a newer one is dropped', async () => {
    const slow = deferred<OutletWorkspace>();
    const fast = deferred<OutletWorkspace>();
    const replies = [slow, fast];
    fake.workspace = () => replies.shift()!.promise;

    const first = refreshOutletWorkspace('outlet-1');
    const second = refreshOutletWorkspace('outlet-1');
    fast.resolve(emptyWorkspace({ orders: [order('new')] }));
    await second;
    assert.deepEqual(store().orders.map((o) => o.id), ['new']);

    slow.resolve(emptyWorkspace({ orders: [order('stale')] }));
    await first;
    assert.deepEqual(store().orders.map((o) => o.id), ['new']);
  });

  test('CT-STORE-10 a refresh that resolves after an outlet switch is dropped', async () => {
    const slow = deferred<OutletWorkspace>();
    fake.workspace = () => slow.promise;
    const refresh = refreshOutletWorkspace('outlet-1');
    activateOutletWorkspace(access('outlet-2', 'user-1'));
    slow.resolve(emptyWorkspace({ orders: [order('outlet-1-order')] }));
    await refresh;
    assert.deepEqual(store().orders, []);
    assert.equal(store().connectedOutlet?.outletId, 'outlet-2');
  });

  for (const [label, next] of [['outlet', access('outlet-2', 'user-1')], ['user', access('outlet-1', 'user-2')]] as const) {
    test(`CT-STORE-11 activating a different ${label} empties cart, orders, tickets and staff`, () => {
      const staff: User = { id: 'user-x', name: 'Ravi', role: 'kitchen', pin: '', avatarInitials: 'RV', title: 'Cook', active: true };
      store().addToCart(product('prod-1', 100), 1);
      useAppStore.setState({
        orders: [order('o1')], tickets: [{ id: 't1' } as KdsTicket], users: [access(), staff],
        staffAttendance: [{ id: 'att-1' } as never], lastCreatedOrder: order('o1'), cartDiscountPercent: 5,
      });

      // Re-activating the same session without a workspace changes nothing.
      activateOutletWorkspace(access());
      assert.equal(store().cartItems.length, 1);

      activateOutletWorkspace(next);
      const state = store();
      assert.deepEqual(state.cartItems, []);
      assert.deepEqual(state.orders, []);
      assert.deepEqual(state.tickets, []);
      assert.deepEqual(state.users, [next]);
      assert.deepEqual(state.staffAttendance, []);
      assert.equal(state.lastCreatedOrder, null);
      assert.equal(state.cartDiscountPercent, 0);
      assert.equal(state.connectedOutlet, next);
      assert.equal(state.currentUser, next);
    });
  }

  test('CT-STORE-14 products whose category is missing from the workspace are filtered out', async () => {
    const workspace = emptyWorkspace({
      categories: [{ id: 'cat-1', name: 'Tea', slug: 'tea' }],
      products: [product('kept', 40, 'cat-1'), product('orphan', 60, 'cat-gone')],
    });
    activateOutletWorkspace(access(), workspace);
    assert.deepEqual(store().products.map((p) => p.id), ['kept']);

    useAppStore.setState({ products: [] });
    fake.workspace = async () => workspace;
    await refreshOutletWorkspace('outlet-1');
    assert.deepEqual(store().products.map((p) => p.id), ['kept']);
  });
});

// ---------- cart ----------

describe('CT-STORE cart', () => {
  test('CT-STORE-12 addToCart merges the same product and add-ons, capped at 1,000', () => {
    const chai = product('chai', 40);
    store().addToCart(chai, 2, [addOn('ginger'), addOn('honey')]);
    store().addToCart(chai, 3, [addOn('honey'), addOn('ginger')]);
    assert.equal(store().cartItems.length, 1);
    assert.equal(store().cartItems[0].quantity, 5);
    assert.equal(store().cartItems[0].lineTotal, 60 * 5);

    store().addToCart(chai, 999, [addOn('ginger'), addOn('honey')]);
    assert.equal(store().cartItems.length, 1);
    assert.equal(store().cartItems[0].quantity, 1000);
    assert.equal(store().cartItems[0].lineTotal, 60 * 1000);

    store().addToCart(chai, 1, [addOn('ginger')]);
    store().addToCart(chai, 1);
    assert.equal(store().cartItems.length, 3, 'different add-ons are separate lines');
  });

  test('CT-STORE-13 updateCartItemQty to zero removes the line', () => {
    store().addToCart(product('a', 10), 1);
    store().addToCart(product('b', 20), 2);
    const [a, b] = store().cartItems;

    store().updateCartItemQty(a.cartItemId, -1);
    assert.deepEqual(store().cartItems.map((item) => item.cartItemId), [b.cartItemId]);

    store().updateCartItemQty(b.cartItemId, -5);
    assert.deepEqual(store().cartItems, []);
  });
});

// ---------- demo persistence ----------

describe('CT-STORE demo persistence', () => {
  test('CT-STORE-15 persisted demo state strips pin, ownerPassword and ownerPin', () => {
    // Demo mode: no connected outlet. The store has no zustand `persist`/`partialize`; demo data is
    // written by persistState() under 'sign_laban_pos_v2' and read back by rehydrateStoreFromStorage().
    const business = {
      id: 'biz-1', name: 'Demo Cafe', brandName: 'Demo', slug: 'demo-cafe', email: 'hello@demo.test',
      ownerName: 'Meera Owner', ownerEmail: 'meera@demo.test', ownerPassword: 'seed-pass', ownerPin: '5555',
    } as never as ReturnType<typeof store>['businesses'][number];
    useAppStore.setState({
      connectedOutlet: null,
      businesses: [business],
      activeBusinessId: 'biz-other',
      users: [{ id: 'usr_1', name: 'Priya', role: 'cashier', pin: '1234', avatarInitials: 'PR', title: 'Cashier', active: true }],
    });
    store().updateBusiness(business.id, { ownerPassword: 'hunter22', ownerPin: '9876' });
    // In memory the owner keeps the PIN (it is needed for demo login); only storage is scrubbed.
    assert.equal(store().users.find((user) => user.id === 'usr_owner_biz-1')?.pin, '9876');

    const saved = JSON.parse(storage.getItem('sign_laban_pos_v2')!);
    assert.ok(saved.users.length >= 1);
    for (const user of saved.users) assert.equal(user.pin, '', user.id);
    for (const saved_business of saved.businesses) {
      assert.equal('ownerPassword' in saved_business, false, saved_business.id);
      assert.equal('ownerPin' in saved_business, false, saved_business.id);
    }
    assert.ok(!storage.getItem('sign_laban_pos_v2')!.includes('hunter22'));

    // Older saved data that still holds secrets is scrubbed on rehydrate, in storage and in memory.
    storage.setItem('sign_laban_pos_v2', JSON.stringify({
      users: [{ id: 'usr_2', name: 'Old', role: 'manager', pin: '4321', avatarInitials: 'OL', title: 'Manager', active: true }],
      businesses: [{ id: business.id, name: business.name, ownerPassword: 'old-secret', ownerPin: '1111' }],
    }));
    rehydrateStoreFromStorage();
    const rewritten = storage.getItem('sign_laban_pos_v2')!;
    assert.ok(!rewritten.includes('4321') && !rewritten.includes('old-secret') && !rewritten.includes('1111'));
    assert.equal(store().users[0].pin, '');
    assert.equal(store().businesses[0].ownerPassword, undefined);
    assert.equal(store().businesses[0].ownerPin, undefined);
  });
});

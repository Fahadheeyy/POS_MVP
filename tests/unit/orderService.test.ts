// CT-PEND: saved checkout and RPC error mapping in services/orderService.ts.
// The Supabase browser client (lib/supabase/client.ts) is replaced by a fake whose rpc result
// each test controls. The service imports it as '@/lib/supabase/client'; tsx resolves the alias
// from tsconfig `paths`, and node:test matches the mock on the resolved file URL, so the mock
// is registered with the absolute URL of the real file.
import { describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import type { CartItem } from '../../types';

type RpcResult = { data: unknown; error: { code: string; message: string; details?: string; hint?: string } | null };
type RpcCall = { name: string; args: Record<string, unknown> | undefined; signal: AbortSignal };

const fake = {
  calls: [] as RpcCall[],
  respond: (async () => ({ data: null, error: null })) as (call: RpcCall) => Promise<RpcResult>,
};

mock.module(new URL('../../lib/supabase/client.ts', import.meta.url).href, {
  namedExports: {
    supabase: {
      rpc: (name: string, args?: Record<string, unknown>) => ({
        abortSignal(signal: AbortSignal) {
          const call = { name, args, signal };
          fake.calls.push(call);
          return fake.respond(call);
        },
      }),
    },
  },
});

// orderService.workspace reads window.location.pathname.
const fakeWindow = { location: { pathname: '/' } };
Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

const {
  OutletAccessDenied,
  RequestRejected,
  orderService,
  pendingCheckoutKey,
  readPendingCheckout,
} = await import('../../services/orderService.ts');

const UNREADABLE = 'The saved checkout is unreadable. Review Today’s Orders before clearing it.';
const GENERIC = 'Could not save or load the outlet data. Check your session and connection.';

class MemoryStorage {
  private readonly items = new Map<string, string>();
  getItem(key: string) { return this.items.has(key) ? this.items.get(key)! : null; }
  setItem(key: string, value: string) { this.items.set(key, String(value)); }
  removeItem(key: string) { this.items.delete(key); }
  clear() { this.items.clear(); }
}

const KEY = pendingCheckoutKey('outlet-1', 'user-1');

function validRecord() {
  return {
    id: '7f1c2a4e-9b3d-4c5e-8f6a-1b2c3d4e5f60',
    items: [{
      cartItemId: 'cart_1',
      product: { id: 'prod-1', name: 'Masala Chai', price: 40 },
      quantity: 2,
      specialInstructions: 'Less sugar',
      selectedAddOns: [{ groupId: 'g1', groupName: 'Extras', item: { id: 'addon-1', name: 'Ginger', price: 5 } }],
      unitPrice: 45,
      lineTotal: 90,
    }],
    orderType: 'dine-in',
    customerName: 'Guest',
    tableNumber: 'T4',
    guestCount: 2,
    discountPercent: 0,
    expectedTotal: 90,
    paymentMode: 'upi',
    paymentReference: 'UPI123',
  };
}

function storageWith(value: unknown) {
  const storage = new MemoryStorage();
  storage.setItem(KEY, typeof value === 'string' ? value : JSON.stringify(value));
  return storage;
}

function respondWith(result: RpcResult) {
  fake.calls = [];
  fake.respond = async () => result;
}

describe('CT-PEND saved checkout', () => {
  test('CT-PEND-01 no saved record returns null', () => {
    assert.equal(readPendingCheckout(new MemoryStorage(), KEY), null);
  });

  test('CT-PEND-02 valid saved record is returned unchanged', () => {
    const record = validRecord();
    assert.deepEqual(readPendingCheckout(storageWith(record), KEY), record);
    // The stored orderType spelling 'dine_in' and cash fields are also accepted.
    const cash = { ...record, orderType: 'dine_in', paymentMode: 'cash', cashTendered: 100, paymentReference: undefined };
    assert.deepEqual(readPendingCheckout(storageWith(cash), KEY), JSON.parse(JSON.stringify(cash)));
  });

  test('CT-PEND-03 truncated JSON throws the unreadable message', () => {
    const json = JSON.stringify(validRecord());
    assert.throws(() => readPendingCheckout(storageWith(json.slice(0, json.length - 7)), KEY), { message: UNREADABLE });
    assert.throws(() => readPendingCheckout(storageWith(''), KEY), { message: UNREADABLE });
  });

  test('CT-PEND-04 invalid records each throw the same message', () => {
    const base = validRecord();
    const item = base.items[0];
    const invalid: Record<string, unknown> = {
      'quantity 0': { ...base, items: [{ ...item, quantity: 0 }] },
      'quantity 1001': { ...base, items: [{ ...item, quantity: 1001 }] },
      'fractional quantity': { ...base, items: [{ ...item, quantity: 1.5 }] },
      '101 items': { ...base, items: Array.from({ length: 101 }, () => item) },
      'no items': { ...base, items: [] },
      'bad id': { ...base, id: 'not-a-uuid' },
      'unknown payment mode': { ...base, paymentMode: 'wallet' },
      'unknown order type': { ...base, orderType: 'drive-thru' },
      'null record': null,
      'array record': [base],
    };
    // 100 items is still accepted, so the 101 case fails on the limit and not on the item shape.
    assert.ok(readPendingCheckout(storageWith({ ...base, items: Array.from({ length: 100 }, () => item) }), KEY));
    for (const [name, record] of Object.entries(invalid)) {
      assert.throws(() => readPendingCheckout(storageWith(record), KEY), { message: UNREADABLE }, name);
    }
  });

  test('CT-PEND-05 pendingCheckoutKey format', () => {
    assert.equal(pendingCheckoutKey('outlet-9', 'user-3'), 'tikkit:pending-sale:outlet-9:user-3');
  });
});

describe('CT-PEND rpc error mapping', () => {
  test('CT-PEND-06 error code 42501 becomes OutletAccessDenied', async () => {
    respondWith({ data: null, error: { code: '42501', message: 'permission denied for function pos_checkout' } });
    await assert.rejects(orderService.workspace('outlet-1'), (error: Error) => {
      assert.ok(error instanceof OutletAccessDenied);
      assert.equal(error.message, 'Your outlet access does not allow this operation.');
      return true;
    });
  });

  test('CT-PEND-07 codes 23505 and P0001 become RequestRejected; P0001 keeps the server message', async () => {
    respondWith({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "orders_pkey"' } });
    await assert.rejects(orderService.shift('outlet-1', 'open', 500), (error: Error) => {
      assert.ok(error instanceof RequestRejected);
      assert.ok(!(error instanceof OutletAccessDenied));
      assert.equal(error.message, 'This record already exists. Review the order before retrying.');
      return true;
    });

    respondWith({ data: null, error: { code: 'P0001', message: 'Masala Chai is not available right now.' } });
    await assert.rejects(orderService.ticket('outlet-1', 'ticket-1', 'advance'), (error: Error) => {
      assert.ok(error instanceof RequestRejected);
      assert.ok(!(error instanceof OutletAccessDenied));
      assert.equal(error.message, 'Masala Chai is not available right now.');
      return true;
    });
  });

  test('CT-PEND-08 any other error is a plain Error, not RequestRejected', async () => {
    for (const code of ['PGRST301', '40001', '57014', '']) {
      respondWith({ data: null, error: { code, message: 'server said ' + code } });
      await assert.rejects(orderService.settings('outlet-1', {}), (error: Error) => {
        assert.equal(error.constructor, Error, code);
        assert.ok(!(error instanceof RequestRejected), code);
        assert.equal(error.message, GENERIC, code);
        return true;
      });
    }
  });

  test('CT-PEND-08 the 15-second timeout is a plain Error, not RequestRejected', async (t) => {
    // AbortSignal.timeout uses Node-internal timers that mock.timers cannot reach, so it is
    // replaced with an equivalent built on the (mocked) global setTimeout.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const timeout = t.mock.method(AbortSignal, 'timeout', (ms: number) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), ms);
      return controller.signal;
    });
    // Same shape postgrest-js resolves with when the fetch is aborted (code '').
    fake.calls = [];
    fake.respond = ({ signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => {
        const reason = signal.reason as DOMException;
        resolve({ data: null, error: { code: '', message: reason.name + ': ' + reason.message, details: '', hint: '' } });
      });
    });

    let settled = false;
    const pending = orderService.checkout('outlet-1', { ...validRecord(), orderType: 'takeaway', paymentMode: 'card' } as never);
    pending.then(() => { settled = true; }, () => { settled = true; });

    assert.deepEqual(timeout.mock.calls.map((call) => call.arguments), [[15000]]);
    assert.equal(fake.calls[0].signal, timeout.mock.calls[0].result);

    t.mock.timers.tick(14999);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false, 'still waiting at 14.999 s');

    t.mock.timers.tick(1);
    await assert.rejects(pending, (error: Error) => {
      assert.equal(error.constructor, Error);
      assert.ok(!(error instanceof RequestRejected));
      assert.equal(error.message, GENERIC);
      return true;
    });
  });

  test('CT-PEND-09 checkout payload maps dine-in and reduces items', async () => {
    const order = { id: 'order-1' };
    respondWith({ data: order, error: null });
    const record = validRecord();
    const extraLine = {
      cartItemId: 'cart_2', product: { id: 'prod-2', name: 'Samosa', price: 20 }, quantity: 3,
      selectedAddOns: [], unitPrice: 20, lineTotal: 60,
    };
    const request = { ...record, items: [...record.items, extraLine], cashTendered: undefined } as unknown as {
      id: string; items: CartItem[]; orderType: 'dine-in'; customerName: string; tableNumber: string; guestCount: number;
      discountPercent: number; expectedTotal: number; paymentMode: 'upi'; paymentReference?: string; cashTendered?: number;
    };

    assert.equal(await orderService.checkout('outlet-1', request), order);
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].name, 'pos_checkout');
    assert.deepEqual(fake.calls[0].args, {
      p_outlet: 'outlet-1',
      p_request: {
        id: record.id,
        customerName: 'Guest',
        tableNumber: 'T4',
        guestCount: 2,
        discountPercent: 0,
        expectedTotal: 90,
        paymentMode: 'upi',
        paymentReference: 'UPI123',
        cashTendered: undefined,
        orderType: 'dine_in',
        items: [
          { productId: 'prod-1', quantity: 2, notes: 'Less sugar', addOns: ['addon-1'] },
          { productId: 'prod-2', quantity: 3, notes: undefined, addOns: [] },
        ],
      },
    });

    for (const orderType of ['takeaway', 'delivery', 'dine_in'] as const) {
      respondWith({ data: order, error: null });
      await orderService.checkout('outlet-1', { ...request, orderType } as never);
      assert.equal((fake.calls[0].args!.p_request as { orderType: string }).orderType, orderType);
    }
  });

  test('CT-PEND-10 workspace view is chosen from the path', async () => {
    const cases: Array<[string, string]> = [
      ['/kds', 'kitchen'],
      ['/owner', 'owner'],
      ['/owner/reports', 'reports'],
      ['/', 'counter'],
      ['/pos', 'counter'],
      ['/manager', 'counter'],
      ['/owner/settings', 'counter'],
    ];
    for (const [path, view] of cases) {
      fakeWindow.location.pathname = path;
      respondWith({ data: { orders: [] }, error: null });
      assert.deepEqual(await orderService.workspace('outlet-7'), { orders: [] });
      assert.equal(fake.calls[0].name, 'get_register_workspace');
      assert.deepEqual(fake.calls[0].args, { p_outlet: 'outlet-7', p_view: view }, path);
    }
  });
});

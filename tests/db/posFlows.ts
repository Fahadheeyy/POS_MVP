// Shared steps for the pos_checkout / pos_refund / pos_ticket / invoice-counter tests.
// Not a test file: imported by posCheckout, posRefund, posTicket and invoiceCounter.
import assert from 'node:assert/strict';
import { calculateCheckoutTotals } from '../../lib/tax/checkoutTotals';
import { cartLine, ids, type TestDb, type UserKey } from '../helpers/db';

/** Demo catalog: Qashtuta Pistachio, 320, linked to the two optional groups below. */
export const PRODUCT = '30000000-0000-0000-0000-000000000001';
/** Demo catalog: Qashtuta Lotus, 280. */
export const PRODUCT2 = '30000000-0000-0000-0000-000000000002';
/** "Extra Sauces & Drizzles": min 0, max 3. */
export const SAUCES = {
  group: '20000000-0000-0000-0000-000000000001',
  options: [1, 2, 3, 4, 5].map((n) => `21000000-0000-0000-0000-00000000000${n}`),
};
/** "Crunch & Add-ons": min 0, max 2. */
export const CRUNCH = {
  group: '20000000-0000-0000-0000-000000000002',
  options: [101, 102, 103, 104].map((n) => `21000000-0000-0000-0000-000000000${n}`),
};

/** A product sold only at outlet 2 (the demo catalog is scoped to outlet A). Add it with addOutlet2Product. */
export const OUTLET2_PRODUCT = '30000000-0000-4000-8000-0000000000e2';

export async function addOutlet2Product(t: TestDb) {
  await t.as(null);
  await t.rows(
    `INSERT INTO public.products (id, tenant_id, outlet_id, category_id, name, price, hsn_sac_code)
     VALUES ($1, $2, $3, '10000000-0000-0000-0000-000000000001', 'QA Outlet 2 Tea', 50, '996331')`,
    [OUTLET2_PRODUCT, ids.tenant, ids.outlet2],
  );
}

/** The financial year pos_checkout uses: April to March, Asia/Kolkata. */
export function financialYear(date = new Date()) {
  const ist = new Date(date.getTime() + 330 * 60_000);
  const start = ist.getUTCFullYear() - (ist.getUTCMonth() < 3 ? 1 : 0);
  return { start, fy: `${start}-${String(start + 1).slice(2)}`, yy: String(start).slice(2) };
}

export const invoiceNo = (n: number, prefix = 'INV') => `${prefix}/${financialYear().yy}/${String(n).padStart(6, '0')}`;

/** The request exactly as it is stored in jsonb (undefined keys dropped). */
const jsonClean = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

export interface Line { productId: string; quantity?: number; addOns?: string[]; notes?: string }
export interface SaleOptions {
  outlet?: string;
  lines?: Line[];
  discountPercent?: number;
  paymentMode?: string;
  orderType?: string;
  tableNumber?: string;
  paymentReference?: string;
  cashTendered?: number;
  id?: string;
  /** Overrides applied to the request last (use to send bad values). */
  override?: Record<string, unknown>;
}

/**
 * Builds a checkout request whose expectedTotal is what the browser would compute from the
 * current menu (read as the database owner), then switches to `user`.
 */
export async function checkoutRequest(t: TestDb, user: UserKey, options: SaleOptions = {}) {
  const outlet = options.outlet ?? ids.outlet;
  const lines = options.lines ?? [{ productId: PRODUCT, quantity: 1 }];
  const discountPercent = options.discountPercent ?? 0;
  const paymentMode = options.paymentMode ?? 'cash';
  await t.as(null);
  const settings = await t.one('public.pos_outlet_settings($1)', [outlet]);
  const cart = [];
  for (const line of lines) {
    const product = (await t.one(
      `(SELECT jsonb_build_object('id', id, 'name', name, 'price', price, 'hsnCode', hsn_sac_code)
        FROM public.products WHERE id::text = $1)`, [line.productId],
    )) ?? { id: line.productId, name: 'unknown', price: 0 };
    const addOns = line.addOns?.length
      ? await t.rows<{ id: string; price: number }>(
        'SELECT id::text AS id, name, price_delta::float8 AS price FROM public.modifier_options WHERE id::text = ANY($1::text[])',
        [line.addOns],
      )
      : [];
    cart.push(cartLine(product, line.quantity ?? 1, addOns));
  }
  const totals = calculateCheckoutTotals(cart as any, discountPercent, settings, settings.stateCode ?? undefined);
  const request: Record<string, unknown> = jsonClean({
    id: options.id ?? crypto.randomUUID(),
    orderType: options.orderType ?? 'takeaway',
    paymentMode,
    discountPercent,
    expectedTotal: totals.grandTotal,
    cashTendered: options.cashTendered ?? (paymentMode === 'cash' ? totals.grandTotal : undefined),
    paymentReference: options.paymentReference,
    tableNumber: options.tableNumber,
    items: lines.map((l) => ({ productId: l.productId, quantity: l.quantity ?? 1, addOns: l.addOns ?? [], notes: l.notes })),
    ...options.override,
  });
  await t.as(user);
  return { request, totals, outlet };
}

/** Sells through pos_checkout as `user` and returns the order payload. Leaves the session as `user`. */
export async function checkout(t: TestDb, user: UserKey, options: SaleOptions = {}) {
  const { request, outlet } = await checkoutRequest(t, user, options);
  return t.one('public.pos_checkout($1,$2)', [request, outlet]);
}

/** Runs a query as the database owner (bypasses RLS). Leaves the session as the database owner. */
export async function inspect<T = any>(t: TestDb, sql: string, params: unknown[] = []) {
  await t.as(null);
  return t.rows<T>(sql, params);
}

/** The KDS ticket of an order (read as the database owner). */
export async function ticketOf(t: TestDb, orderId: string) {
  const [ticket] = await inspect(t, 'SELECT * FROM public.kds_tickets WHERE order_id = $1', [orderId]);
  assert.ok(ticket, 'order has a ticket');
  return ticket;
}

/** Asserts the promise rejects with a message matching `message` (and SQLSTATE `code` when given). */
export async function rejects(promise: Promise<unknown>, message: RegExp, code?: string) {
  await assert.rejects(promise, (error: any) => {
    assert.match(error.message, message);
    if (code) assert.equal(error.code, code, `SQLSTATE for "${error.message}"`);
    return true;
  });
}

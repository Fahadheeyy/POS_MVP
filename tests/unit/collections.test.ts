import test from 'node:test';
import assert from 'node:assert/strict';
import { collections } from '../../lib/tax/collections';
import { monthlyTaxReport } from '../../lib/tax/monthlyReport';
import type { Order, SystemSettings } from '../../types';

let seq = 0;
function order(overrides: Partial<Order> = {}): Order {
  seq += 1;
  return {
    id: `order-${seq}`,
    orderNumber: `T-${seq}`,
    type: 'takeaway',
    customerName: 'Walk-in',
    guestCount: 1,
    items: [],
    subtotal: 200,
    discount: 0,
    cgst: 5,
    sgst: 5,
    tax: 10,
    total: 210,
    paymentMode: 'cash',
    paymentStatus: 'paid',
    cashierId: 'cashier-1',
    cashierName: 'Asha',
    status: 'completed',
    createdAt: '2026-04-10T05:00:00.000Z', // 10:30 IST, 10 Apr 2026
    ...overrides,
  };
}

const gstSettings = (overrides: Partial<SystemSettings> = {}) =>
  ({ gstin: '29ABCDE1234F1Z5', gstRate: 5, isGstEnabled: true, ...overrides }) as SystemSettings;

// IST = UTC + 05:30
const DAY1 = '2026-04-10';
const DAY2 = '2026-04-11';
const DAY1_NOON = '2026-04-10T06:30:00.000Z';
const DAY2_NOON = '2026-04-11T06:30:00.000Z';

test('CT-COL-01 sale and refund on the same IST day net to 0', () => {
  const o = order({ paymentStatus: 'refunded', createdAt: DAY1_NOON, refundedAt: '2026-04-10T09:00:00.000Z' });
  const r = collections([o], DAY1, DAY1);
  assert.equal(r.count, 1);
  assert.equal(r.sales, 210);
  assert.equal(r.refunds, 210);
  assert.equal(r.net, 0);
  assert.equal(r.cash, 0);
});

test('CT-COL-02 sale on day 1, refund on day 2', () => {
  const refunded = order({ paymentStatus: 'refunded', createdAt: DAY1_NOON, refundedAt: DAY2_NOON, paymentMode: 'upi' });
  const asPaid = { ...refunded, paymentStatus: 'paid' as const, refundedAt: undefined };

  // Day 1 looks exactly as if the refund had not happened.
  assert.deepEqual(collections([refunded], DAY1, DAY1), collections([asPaid], DAY1, DAY1));
  assert.equal(collections([refunded], DAY1, DAY1).net, 210);

  const day2 = collections([refunded], DAY2, DAY2);
  assert.equal(day2.count, 0);
  assert.equal(day2.sales, 0);
  assert.equal(day2.refunds, 210);
  assert.equal(day2.net, -210);
  assert.equal(day2.upi, -210);
});

test('CT-COL-03 (pins current behaviour) refunded order with no refundedAt is never deducted', () => {
  // Open decision: a refunded order without refundedAt should probably be deducted
  // (e.g. on its createdAt day) or rejected. Today the refund is silently ignored.
  const o = order({ paymentStatus: 'refunded', createdAt: DAY1_NOON, refundedAt: undefined });
  const r = collections([o], DAY1, DAY2);
  assert.equal(r.count, 1);
  assert.equal(r.sales, 210);
  assert.equal(r.refunds, 0);
  assert.equal(r.net, 210);
  assert.equal(r.cash, 210);
});

test('CT-COL-04 23:59:59 IST and 00:00:00 IST fall on different business dates', () => {
  const late = order({ createdAt: '2026-04-10T18:29:59.000Z', total: 100 }); // 23:59:59 IST 10 Apr
  const early = order({ createdAt: '2026-04-10T18:30:00.000Z', total: 50 }); // 00:00:00 IST 11 Apr
  const d1 = collections([late, early], DAY1, DAY1);
  const d2 = collections([late, early], DAY2, DAY2);
  assert.equal(d1.count, 1);
  assert.equal(d1.sales, 100);
  assert.equal(d2.count, 1);
  assert.equal(d2.sales, 50);
});

test('CT-COL-05 from and through are both inclusive', () => {
  const before = order({ createdAt: '2026-04-09T18:29:59.000Z', total: 1 }); // 9 Apr 23:59:59 IST
  const firstEdge = order({ createdAt: '2026-04-09T18:30:00.000Z', total: 10 }); // 10 Apr 00:00 IST
  const lastEdge = order({ createdAt: '2026-04-12T18:29:59.000Z', total: 100 }); // 12 Apr 23:59:59 IST
  const after = order({ createdAt: '2026-04-12T18:30:00.000Z', total: 1000 }); // 13 Apr 00:00 IST
  const r = collections([before, firstEdge, lastEdge, after], '2026-04-10', '2026-04-12');
  assert.equal(r.count, 2);
  assert.equal(r.sales, 110);

  // Refund edges too.
  const refundEdge = order({
    paymentStatus: 'refunded',
    createdAt: '2026-04-01T06:00:00.000Z',
    refundedAt: '2026-04-12T18:29:59.000Z',
    total: 7,
  });
  assert.equal(collections([refundEdge], '2026-04-10', '2026-04-12').refunds, 7);
});

test('CT-COL-06 tender split: cash + upi + card equals net', () => {
  const orders = [
    order({ paymentMode: 'cash', total: 105.55, createdAt: DAY1_NOON }),
    order({ paymentMode: 'upi', total: 249.99, createdAt: DAY1_NOON }),
    order({ paymentMode: 'card', total: 0.1, createdAt: DAY1_NOON }),
    order({ paymentMode: 'upi', total: 33.33, createdAt: DAY1_NOON, paymentStatus: 'refunded', refundedAt: DAY2_NOON }),
    order({ paymentMode: 'card', total: 12.2, createdAt: DAY1_NOON, paymentStatus: 'refunded', refundedAt: DAY1_NOON }),
    order({ paymentMode: 'cash', total: 0.7, createdAt: DAY2_NOON }),
  ];
  for (const [from, through] of [[DAY1, DAY1], [DAY2, DAY2], [DAY1, DAY2]]) {
    const r = collections(orders, from, through);
    const paise = (n: number) => Math.round(n * 100);
    assert.equal(paise(r.cash) + paise(r.upi) + paise(r.card), paise(r.net), `${from}..${through}`);
    assert.equal(paise(r.net), paise(r.sales) - paise(r.refunds));
  }
  const both = collections(orders, DAY1, DAY2);
  assert.equal(both.cash, 106.25);
  assert.equal(both.upi, 249.99); // 249.99 + 33.33 sold - 33.33 refunded
  assert.equal(both.card, 0.1); // 0.10 + 12.20 sold - 12.20 refunded
  assert.equal(both.net, 356.34);
});

test('CT-COL-07 paid but cancelled order is excluded', () => {
  const cancelled = order({ paymentStatus: 'paid', status: 'cancelled', createdAt: DAY1_NOON });
  const pending = order({ paymentStatus: 'pending', status: 'preparing', createdAt: DAY1_NOON });
  const r = collections([cancelled, pending], DAY1, DAY1);
  assert.deepEqual(r, { count: 0, sales: 0, refunds: 0, net: 0, cash: 0, upi: 0, card: 0 });
});

test('CT-COL-08 1,000 orders of 0.10 sum exactly with no floating-point drift', () => {
  const orders = Array.from({ length: 1000 }, () => order({ total: 0.1, createdAt: DAY1_NOON }));
  const r = collections(orders, DAY1, DAY1);
  assert.equal(r.count, 1000);
  assert.equal(r.sales, 100);
  assert.equal(r.net, 100);
  assert.equal(r.cash, 100);
});

test('CT-GSTR-01 invoice in March, credit note in April', () => {
  const o = order({
    invoiceNumber: 'INV/2526/0042',
    creditNoteNumber: 'CN/2627/0001',
    paymentStatus: 'refunded',
    createdAt: '2026-03-31T10:00:00.000Z',
    refundedAt: '2026-04-02T10:00:00.000Z',
    receiptSettings: gstSettings(),
  });

  const march = monthlyTaxReport([o], '2026-03');
  assert.equal(march.length, 1);
  assert.equal(march[0].documentType, 'Invoice');
  assert.equal(march[0].documentNumber, 'INV/2526/0042');
  assert.equal(march[0].date, '2026-03-31');
  assert.equal(march[0].total, 210);

  const april = monthlyTaxReport([o], '2026-04');
  assert.equal(april.length, 1);
  assert.equal(april[0].documentType, 'Credit note');
  assert.equal(april[0].documentNumber, 'CN/2627/0001');
  assert.equal(april[0].invoiceNumber, 'INV/2526/0042');
  assert.equal(april[0].date, '2026-04-02');
  assert.equal(april[0].taxableValue, -200);
  assert.equal(april[0].cgst, -5);
  assert.equal(april[0].sgst, -5);
  assert.equal(april[0].total, -210);
});

test('CT-GSTR-02 orders with no invoice number, no GSTIN, or GST off are skipped', () => {
  const month = '2026-04';
  const skipped = [
    order({ invoiceNumber: undefined, receiptSettings: gstSettings() }),
    order({ invoiceNumber: '', receiptSettings: gstSettings() }),
    order({ invoiceNumber: 'INV/1', receiptSettings: gstSettings({ gstin: '' }) }),
    order({ invoiceNumber: 'INV/2', receiptSettings: undefined }),
    order({ invoiceNumber: 'INV/3', receiptSettings: gstSettings({ isGstEnabled: false }) }),
  ];
  assert.deepEqual(monthlyTaxReport(skipped, month), []);

  // Control: a complete order is reported (isGstEnabled missing counts as on).
  const ok = order({ invoiceNumber: 'INV/4', receiptSettings: gstSettings({ isGstEnabled: undefined }) });
  assert.equal(monthlyTaxReport([...skipped, ok], month).length, 1);
});

test('CT-GSTR-03 sorted by date, then document number', () => {
  const s = gstSettings();
  const orders = [
    order({ invoiceNumber: 'INV/0003', createdAt: '2026-04-12T06:00:00.000Z', receiptSettings: s }),
    order({ invoiceNumber: 'INV/0002', createdAt: '2026-04-10T12:00:00.000Z', receiptSettings: s }),
    order({ invoiceNumber: 'INV/0001', createdAt: '2026-04-10T13:00:00.000Z', receiptSettings: s }),
    order({
      invoiceNumber: 'INV/0000',
      creditNoteNumber: 'CN/0001',
      paymentStatus: 'refunded',
      createdAt: '2026-03-20T06:00:00.000Z',
      refundedAt: '2026-04-10T06:00:00.000Z',
      receiptSettings: s,
    }),
  ];
  const rows = monthlyTaxReport(orders, '2026-04');
  assert.deepEqual(
    rows.map((r) => [r.date, r.documentNumber]),
    [
      ['2026-04-10', 'CN/0001'],
      ['2026-04-10', 'INV/0001'],
      ['2026-04-10', 'INV/0002'],
      ['2026-04-12', 'INV/0003'],
    ]
  );
});

test('CT-GSTR-04 taxable value is subtotal minus discount; credit note mirrors it negative', () => {
  const o = order({
    subtotal: 500,
    discount: 50,
    cgst: 11.25,
    sgst: 11.25,
    tax: 22.5,
    total: 473,
    invoiceNumber: 'INV/9',
    creditNoteNumber: 'CN/9',
    paymentStatus: 'refunded',
    createdAt: '2026-04-05T06:00:00.000Z',
    refundedAt: '2026-04-06T06:00:00.000Z',
    receiptSettings: gstSettings(),
  });
  const [invoice, credit] = monthlyTaxReport([o], '2026-04');
  assert.equal(invoice.documentType, 'Invoice');
  assert.equal(invoice.taxableValue, 450);
  assert.equal(credit.documentType, 'Credit note');
  assert.equal(credit.taxableValue, -450);
  assert.equal(credit.cgst, -invoice.cgst);
  assert.equal(credit.sgst, -invoice.sgst);
  assert.equal(credit.total, -invoice.total);
});

test('CT-GSTR-05 (pins current behaviour) rounding adjustment has no column', () => {
  // Open decision: should the report carry a rounding-adjustment column so that
  // taxable + CGST + SGST + rounding == total? Today it does not, and the
  // difference is invisible in the export.
  const o = order({
    subtotal: 199,
    discount: 0,
    cgst: 4.98,
    sgst: 4.98,
    tax: 9.96,
    roundingAdjustment: 0.04,
    total: 209,
    invoiceNumber: 'INV/77',
    receiptSettings: gstSettings(),
  });
  const [row] = monthlyTaxReport([o], '2026-04');
  assert.deepEqual(Object.keys(row).sort(), [
    'cgst',
    'date',
    'documentNumber',
    'documentType',
    'gstRate',
    'gstin',
    'invoiceNumber',
    'recipientGstin',
    'recipientName',
    'sgst',
    'stateCode',
    'supplyType',
    'taxableValue',
    'total',
  ]);
  assert.equal(row.total, 209);
  assert.equal(Math.round((row.taxableValue + row.cgst + row.sgst) * 100) / 100, 208.96);
});

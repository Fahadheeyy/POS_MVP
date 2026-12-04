// CT-RCPT: GSTIN checks and the Rule 46 lines printed on a tax invoice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gstinCheckCharacter, isValidGstin, normalizeGstin } from '../../lib/tax/gstin';
import { halfRate, taxInvoiceDetails } from '../../lib/tax/taxInvoice';
import { monthlyTaxReport } from '../../lib/tax/monthlyReport';
import type { Order, SystemSettings } from '../../types';

test('CT-RCPT-01 GSTIN check character', () => {
  assert.equal(isValidGstin('27AAPFU0939F1ZV'), true);
  assert.equal(isValidGstin('29AAGCB7383J1Z4'), true);
  assert.equal(isValidGstin('27AAPFU0939F1ZW'), false, 'one character off');
  assert.equal(isValidGstin('27aapfu0939f1zv'), false, 'callers normalise first');
  assert.equal(isValidGstin('27AAPFU0939F0ZV'), false, 'entity number 0 is not allowed');
  assert.equal(isValidGstin('27AAPFU0939F1Z'), false);
  assert.equal(gstinCheckCharacter('27AAPFU0939F1Z'), 'V');
  assert.equal(normalizeGstin(' 27aapfu 0939f 1zv '), '27AAPFU0939F1ZV');
});

const settings: Partial<SystemSettings> = {
  storeName: 'Sign Laban Indiranagar', legalName: 'Sign Laban Foods India Pvt Ltd', gstin: '29AABCS1429B1Z8',
  stateCode: '29', stateName: 'Karnataka', gstRate: 5, isGstEnabled: true,
};

function order(overrides: Partial<Order> = {}): Order {
  return {
    id: 'o1', orderNumber: 'Token #1', type: 'dine-in', customerName: 'Guest', guestCount: 1,
    items: [
      { cartItemId: 'a', quantity: 1, selectedAddOns: [], unitPrice: 200, lineTotal: 200,
        product: { id: 'p1', name: 'Tea', price: 200, categoryId: 'c', image: '', station: 'Cold', description: '', hsnCode: '996331' } },
      { cartItemId: 'b', quantity: 1, selectedAddOns: [], unitPrice: 100, lineTotal: 100,
        product: { id: 'p2', name: 'Water', price: 100, categoryId: 'c', image: '', station: 'Cold', description: '', hsnCode: '220190' } },
    ],
    subtotal: 300, discount: 30, cgst: 6.75, sgst: 6.75, tax: 13.5, total: 284, paymentMode: 'cash',
    paymentStatus: 'paid', cashierId: 'u', cashierName: 'Priya', status: 'preparing', createdAt: '2026-04-10T06:00:00Z',
    invoiceNumber: 'INV/26/000001', posStateCode: '29', gstRate: 5, receiptSettings: settings as SystemSettings,
    ...overrides,
  } as Order;
}

test('CT-RCPT-02 tax invoice details', () => {
  assert.deepEqual(taxInvoiceDetails(order(), settings), {
    supplierName: 'Sign Laban Foods India Pvt Ltd', gstin: '29AABCS1429B1Z8', placeOfSupply: 'Karnataka (29)',
    serviceMode: 'Dine-in', sacCodes: '996331, 220190', gstRate: 5, taxableValue: 270, supplyType: 'B2C',
  });
  assert.equal(halfRate(5), '2.5%');
  assert.equal(halfRate(18), '9%');
  // Orders sold before 00033 have no legal or state name: fall back to the store name and code.
  const old = taxInvoiceDetails(order({ type: 'takeaway' }), { storeName: 'Outlet A', gstRate: 5 });
  assert.equal(old.supplierName, 'Outlet A');
  assert.equal(old.placeOfSupply, '29');
  assert.equal(old.serviceMode, 'Takeaway');
  assert.equal(taxInvoiceDetails(order({ customerGstin: '27AAPFU0939F1ZV' }), settings).supplyType, 'B2B');
});

test('CT-RCPT-03 the monthly GST report separates B2B invoices', () => {
  const rows = monthlyTaxReport([
    order(),
    order({ id: 'o2', invoiceNumber: 'INV/26/000002', customerName: 'Acme Traders', customerGstin: '27AAPFU0939F1ZV' }),
  ], '2026-04');
  assert.deepEqual(rows.map((row) => [row.documentNumber, row.supplyType, row.recipientGstin, row.recipientName]), [
    ['INV/26/000001', 'B2C', '', ''],
    ['INV/26/000002', 'B2B', '27AAPFU0939F1ZV', 'Acme Traders'],
  ]);
});

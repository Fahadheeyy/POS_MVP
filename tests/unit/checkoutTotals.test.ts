// CT-TOT: the register's checkout total (lib/tax/checkoutTotals.ts), worked in whole paise.
// tests/db/checkoutParity.test.ts checks the same function against pos_checkout itself.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateCheckoutTotals } from '../../lib/tax/checkoutTotals';

const line = (unitPrice: number, quantity = 1) => ({ unitPrice, quantity, lineTotal: unitPrice * quantity }) as any;
const gstOff = { isGstEnabled: false, gstRate: 5, roundingStrategy: 'round_half_up' as const };
const gst5 = { isGstEnabled: true, gstRate: 5, roundingStrategy: 'round_half_up' as const };

describe('CT-TOT checkout totals in whole paise', () => {
  test('CT-TOT-01 a paise subtotal is exact before the discount is taken', () => {
    // As floats 12.49 + 2 x 33.33 is 79.14999..., which made the 10% discount 7.91.
    const totals = calculateCheckoutTotals([line(12.49), line(33.33, 2)], 10, gstOff);
    assert.equal(totals.grossSubtotal, 79.15);
    assert.equal(totals.discountTotal, 7.92);
    assert.equal(totals.grandTotal, 71.23);
    assert.equal(totals.roundingAdjustment, 0);
  });

  test('CT-TOT-02 each line\'s discount share rounds half up, multiplied before divided', () => {
    // 2.50 x 0.99 / 3.00 = 0.825 -> 0.83 and 0.50 x 0.99 / 3.00 = 0.165 -> 0.17.
    const totals = calculateCheckoutTotals([line(2.5), line(0.5)], 33, gstOff);
    assert.equal(totals.discountTotal, 1);
    assert.equal(totals.grandTotal, 2);
  });

  test('CT-TOT-03 GST is taken per line and rounded to the rupee', () => {
    // 149.99: CGST round(149.99 x 2.5%) = 3.75 each side, 157.49 before rounding, 157 after.
    const totals = calculateCheckoutTotals([line(149.99)], 0, gst5);
    assert.equal(totals.cgstTotal, 3.75);
    assert.equal(totals.sgstTotal, 3.75);
    assert.equal(totals.taxTotal, 7.5);
    assert.equal(totals.preRoundingTotal, 157.49);
    assert.equal(totals.roundingAdjustment, -0.49);
    assert.equal(totals.grandTotal, 157);
  });

  test('CT-TOT-04 no rounding when the outlet turns it off, and none with GST off', () => {
    assert.equal(calculateCheckoutTotals([line(149.99)], 0, { ...gst5, roundingStrategy: 'none' }).grandTotal, 157.49);
    assert.equal(calculateCheckoutTotals([line(0.99, 3)], 0, gstOff).grandTotal, 2.97);
  });

  test('CT-TOT-05 an empty cart and a 100% discount both total zero', () => {
    assert.equal(calculateCheckoutTotals([], 0, gst5).grandTotal, 0);
    const free = calculateCheckoutTotals([line(39.95), line(87.5, 3)], 100, gst5);
    assert.equal(free.discountTotal, 302.45);
    assert.equal(free.taxTotal, 0);
    assert.equal(free.grandTotal, 0);
  });

  test('CT-TOT-06 add-on prices that are not exact as floats still give whole paise', () => {
    // 12.49 + 0.1 is 12.590000000000002 as a float.
    const totals = calculateCheckoutTotals([line(12.49 + 0.1, 7)], 0, gstOff);
    assert.equal(totals.grandTotal, 88.13);
  });
});

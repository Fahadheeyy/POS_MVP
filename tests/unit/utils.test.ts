import test from 'node:test';
import assert from 'node:assert/strict';
import { businessDate } from '../../utils/businessDate';
import { formatINR } from '../../utils/formatters';

test('CT-UTIL-01 businessDate: 18:29 UTC is the same IST day, 18:30 UTC is the next', () => {
  assert.equal(businessDate('2026-04-10T18:29:00.000Z'), '2026-04-10');
  assert.equal(businessDate('2026-04-10T18:30:00.000Z'), '2026-04-11');
  // Date objects behave the same as ISO strings.
  assert.equal(businessDate(new Date('2026-04-10T18:29:59.999Z')), '2026-04-10');
  assert.equal(businessDate(new Date('2026-04-10T18:30:00.000Z')), '2026-04-11');
  // Year rollover.
  assert.equal(businessDate('2026-12-31T18:30:00.000Z'), '2027-01-01');
});

test('CT-UTIL-02 formatINR uses Indian grouping; negatives and zero correct', () => {
  assert.equal(formatINR(100000), '₹1,00,000.00');
  assert.equal(formatINR(12345678.9), '₹1,23,45,678.90');
  assert.equal(formatINR(999), '₹999.00');
  assert.equal(formatINR(1000), '₹1,000.00');
  assert.equal(formatINR(0), '₹0.00');
  assert.equal(formatINR(-100000), '-₹1,00,000.00');
  assert.equal(formatINR(-0.5), '-₹0.50');
  assert.equal(formatINR(Number.NaN), '₹0.00');
});

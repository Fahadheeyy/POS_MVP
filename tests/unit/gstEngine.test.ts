import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateGst,
  formatRule46InvoiceNumber,
  getIndianFinancialYear,
  roundCurrency,
  roundToNearestRupee,
  type GstCalculationResult,
} from '../../lib/tax/gstEngine';

const KA = '29';

function numericFields(result: GstCalculationResult): Array<[string, number]> {
  const out: Array<[string, number]> = [];
  for (const [key, value] of Object.entries(result)) {
    if (typeof value === 'number') out.push([key, value]);
  }
  return out;
}

test('CT-TAX-01 composition scheme: all rates and tax are 0, total equals taxable value', () => {
  const result = calculateGst({
    items: [
      { name: 'Masala Dosa', unitPrice: 120, quantity: 2 },
      { name: 'Filter Coffee', unitPrice: 40, quantity: 1, isTaxInclusive: true },
    ],
    outletStateCode: KA,
    isCompositionScheme: true,
    standardGstRate: 5,
  });

  assert.equal(result.cgstRate, 0);
  assert.equal(result.sgstRate, 0);
  assert.equal(result.igstRate, 0);
  assert.equal(result.cgstTotal, 0);
  assert.equal(result.sgstTotal, 0);
  assert.equal(result.igstTotal, 0);
  assert.equal(result.taxTotal, 0);
  for (const line of result.items) {
    assert.equal(line.totalTax, 0, `${line.name} tax`);
    assert.equal(line.lineTotal, line.taxableValue, `${line.name} line total`);
  }
  // Inclusive price is not reverse-calculated under composition.
  assert.equal(result.taxableValue, 280);
  assert.equal(result.preRoundingTotal, result.taxableValue);
  assert.equal(result.grandTotal, result.taxableValue);
  assert.equal(result.roundingAdjustment, 0);

  // Composition also wins over inter-state supply: no IGST either.
  const interState = calculateGst({
    items: [{ name: 'Idli', unitPrice: 60, quantity: 1 }],
    outletStateCode: KA,
    placeOfSupplyStateCode: '27',
    isCompositionScheme: true,
  });
  assert.equal(interState.igstRate, 0);
  assert.equal(interState.taxTotal, 0);
  assert.equal(interState.grandTotal, interState.taxableValue);
});

test('CT-TAX-02 tax-inclusive item of 105 at 5%', () => {
  const result = calculateGst({
    items: [{ name: 'Thali', unitPrice: 105, quantity: 1, isTaxInclusive: true }],
    outletStateCode: KA,
    standardGstRate: 5,
  });
  const [line] = result.items;
  assert.equal(line.taxableValue, 100);
  assert.equal(line.cgstAmount, 2.5);
  assert.equal(line.sgstAmount, 2.5);
  assert.equal(line.totalTax, 5);
  assert.equal(line.lineTotal, 105);
  assert.equal(result.grandTotal, 105);
});

test('CT-TAX-03 (pins current behaviour) order discount of 100 over three equal lines', () => {
  // Open decision: should the last line absorb the rounding remainder so the
  // line discounts add up to the order discount? Today each line rounds on its
  // own and 0.01 of the discount is lost.
  const result = calculateGst({
    items: [
      { name: 'A', unitPrice: 100, quantity: 1 },
      { name: 'B', unitPrice: 100, quantity: 1 },
      { name: 'C', unitPrice: 100, quantity: 1 },
    ],
    outletStateCode: KA,
    orderDiscountTotal: 100,
  });
  assert.deepEqual(result.items.map((l) => l.discountAmount), [33.33, 33.33, 33.33]);
  assert.equal(result.discountTotal, 99.99);
  assert.equal(result.taxableValue, 200.01);
});

test('CT-TAX-04 discount larger than a line gross clamps taxable at 0 with no negative tax', () => {
  for (const isTaxInclusive of [false, true]) {
    const result = calculateGst({
      items: [{ name: 'Samosa', unitPrice: 100, quantity: 1, isTaxInclusive, itemDiscountAmount: 150 }],
      outletStateCode: KA,
    });
    const [line] = result.items;
    assert.equal(line.taxableValue, 0, `inclusive=${isTaxInclusive}`);
    assert.equal(line.cgstAmount, 0);
    assert.equal(line.sgstAmount, 0);
    assert.equal(line.totalTax, 0);
    assert.equal(line.lineTotal, 0);
    assert.equal(result.taxTotal, 0);
    assert.equal(result.grandTotal, 0);
  }

  // Order-level discount larger than the whole order.
  const order = calculateGst({
    items: [{ name: 'Tea', unitPrice: 20, quantity: 1 }],
    outletStateCode: KA,
    orderDiscountTotal: 50,
  });
  assert.equal(order.taxableValue, 0);
  assert.equal(order.taxTotal, 0);
  assert.ok(order.grandTotal >= 0);
});

test('CT-TAX-05 rounding boundary 100.49 down, 100.50 up, strategy none leaves it', () => {
  assert.equal(roundToNearestRupee(100.49), 100);
  assert.equal(roundToNearestRupee(100.5), 101);

  const at = (unitPrice: number, roundingStrategy?: 'round_half_up' | 'none') =>
    calculateGst({
      items: [{ name: 'X', unitPrice, quantity: 1 }],
      outletStateCode: KA,
      isCompositionScheme: true, // tax 0 so preRoundingTotal == unitPrice
      roundingStrategy,
    });

  const down = at(100.49);
  assert.equal(down.preRoundingTotal, 100.49);
  assert.equal(down.grandTotal, 100);
  assert.equal(down.roundingAdjustment, -0.49);

  const up = at(100.5);
  assert.equal(up.preRoundingTotal, 100.5);
  assert.equal(up.grandTotal, 101);
  assert.equal(up.roundingAdjustment, 0.5);

  const none = at(100.49, 'none');
  assert.equal(none.roundingAdjustment, 0);
  assert.equal(none.grandTotal, 100.49);
});

test('CT-TAX-06 roundCurrency half cases', () => {
  assert.equal(roundCurrency(4.975), 4.98);
  assert.equal(roundCurrency(1.005), 1.01);
  assert.equal(roundCurrency(1.125), 1.13);
});

test('CT-TAX-07 B2B only when the customer GSTIN matches the pattern', () => {
  const classify = (customerGstin?: string) =>
    calculateGst({ items: [{ name: 'X', unitPrice: 100, quantity: 1 }], outletStateCode: KA, customerGstin }).b2bOrB2c;

  assert.equal(classify('29ABCDE1234F1Z5'), 'B2B');
  assert.equal(classify(' 29ABCDE1234F1Z5 '), 'B2B', 'surrounding spaces are trimmed');

  for (const bad of [
    undefined,
    '',
    '29abcde1234f1z5', // lower case
    '29ABCDE1234F1X5', // 14th char must be Z
    '29ABCDE1234F0Z5', // 13th char must be 1-9 or A-Z
    '29ABCDE1234F1Z', // too short
    '29ABCDE1234F1Z55', // too long
    'XXABCDE1234F1Z5', // state code not digits
  ]) {
    assert.equal(classify(bad), 'B2C_SMALL', `GSTIN ${JSON.stringify(bad)}`);
  }
});

test('CT-TAX-08 empty item list gives all-zero totals and no NaN', () => {
  const result = calculateGst({ items: [], outletStateCode: KA, orderDiscountTotal: 50, serviceChargePercent: 10 });
  for (const [key, value] of numericFields(result)) {
    assert.ok(!Number.isNaN(value), `${key} is NaN`);
  }
  assert.equal(result.grossSubtotal, 0);
  assert.equal(result.discountTotal, 0);
  assert.equal(result.taxableValue, 0);
  assert.equal(result.serviceCharge, 0);
  assert.equal(result.taxTotal, 0);
  assert.equal(result.preRoundingTotal, 0);
  assert.equal(result.roundingAdjustment, 0);
  assert.equal(result.grandTotal, 0);
  assert.deepEqual(result.items, []);
  assert.deepEqual(result.hsnSummary, []);
});

test('CT-TAX-09 HSN summary groups by code and group sums equal the totals', () => {
  const result = calculateGst({
    items: [
      { name: 'Biryani', unitPrice: 249, quantity: 2 },
      { name: 'Raita', unitPrice: 39, quantity: 1, hsnSacCode: '996331' },
      { name: 'Packaged Water', unitPrice: 20, quantity: 3, hsnSacCode: '2201' },
      { name: 'Chips', unitPrice: 25.5, quantity: 1, hsnSacCode: '2201' },
    ],
    outletStateCode: KA,
    orderDiscountTotal: 17,
  });

  assert.deepEqual(result.hsnSummary.map((h) => h.hsnSacCode).sort(), ['2201', '996331']);

  for (const group of result.hsnSummary) {
    const lines = result.items.filter((l) => l.hsnSacCode === group.hsnSacCode);
    assert.equal(group.taxableValue, roundCurrency(lines.reduce((s, l) => s + l.taxableValue, 0)));
    assert.equal(group.cgstAmount, roundCurrency(lines.reduce((s, l) => s + l.cgstAmount, 0)));
    assert.equal(group.sgstAmount, roundCurrency(lines.reduce((s, l) => s + l.sgstAmount, 0)));
    assert.equal(group.totalTax, roundCurrency(group.cgstAmount + group.sgstAmount + group.igstAmount));
  }

  const sum = (pick: (h: GstCalculationResult['hsnSummary'][number]) => number) =>
    roundCurrency(result.hsnSummary.reduce((s, h) => s + pick(h), 0));
  assert.equal(sum((h) => h.taxableValue), result.taxableValue);
  assert.equal(sum((h) => h.cgstAmount), result.cgstTotal);
  assert.equal(sum((h) => h.sgstAmount), result.sgstTotal);
  assert.equal(sum((h) => h.igstAmount), result.igstTotal);
  assert.equal(sum((h) => h.totalTax), result.taxTotal);
});

test('CT-TAX-10 rates 0, 12, 18 and 28 split half and half', () => {
  const cases: Array<[number, number, number]> = [
    // rate, expected half-tax on 199, expected pre-rounding total
    [0, 0, 199],
    [12, 11.94, 222.88],
    [18, 17.91, 234.82],
    [28, 27.86, 254.72],
  ];
  for (const [rate, half, total] of cases) {
    const result = calculateGst({
      items: [{ name: 'X', unitPrice: 199, quantity: 1 }],
      outletStateCode: KA,
      standardGstRate: rate,
    });
    assert.equal(result.cgstRate, rate / 2, `cgst rate @${rate}`);
    assert.equal(result.sgstRate, rate / 2, `sgst rate @${rate}`);
    assert.equal(result.igstRate, 0);
    assert.equal(result.cgstTotal, half, `cgst @${rate}`);
    assert.equal(result.sgstTotal, half, `sgst @${rate}`);
    assert.equal(result.taxTotal, roundCurrency(half * 2));
    assert.equal(result.preRoundingTotal, total, `total @${rate}`);
    assert.equal(result.grandTotal, Math.round(total));
  }
});

test('CT-TAX-11 getIndianFinancialYear at the 31 Mar / 1 Apr IST boundary', () => {
  // 31 Mar 2026 23:59 IST
  assert.deepEqual(getIndianFinancialYear(new Date('2026-03-31T18:29:00Z')), { full: '2025-26', short: '2526' });
  // 1 Apr 2026 00:00 IST == 31 Mar 2026 18:30 UTC
  assert.deepEqual(getIndianFinancialYear(new Date('2026-03-31T18:30:00Z')), { full: '2026-27', short: '2627' });
});

test('CT-TAX-12 formatRule46InvoiceNumber length, prefix cleaning and five-digit sequence', () => {
  // Odd characters are stripped from the prefix; letters, digits, '/' and '-' stay.
  assert.equal(formatRule46InvoiceNumber('S L#I_./', 42, '2627'), 'SLI/2627/0042');
  assert.equal(formatRule46InvoiceNumber('INV-', 7, '2627'), 'INV-2627/0007');

  // Sequence 10000 keeps all five digits.
  assert.equal(formatRule46InvoiceNumber('SLI/', 10000, '2627'), 'SLI/2627/10000');
  // Falls back to the 2-digit FY when the full form would exceed 16.
  assert.equal(formatRule46InvoiceNumber('TIKKIT/', 10000, '2627'), 'TIKKIT/26/10000');

  for (const prefix of ['', 'A/', 'SLI/', 'TIKKIT/', 'VERYLONGPREFIX/', 'X'.repeat(40)]) {
    for (const seq of [1, 42, 9999, 10000, 123456]) {
      const out = formatRule46InvoiceNumber(prefix, seq, '2627');
      assert.ok(out.length <= 16, `${prefix}/${seq} -> ${out} (${out.length})`);
    }
  }
});

test(
  'CT-TAX-12b long prefix must not truncate the sequence (distinct sequences stay distinct)',
  () => {
    const a = formatRule46InvoiceNumber('ABCDEFGHIJ/', 10000, '2627');
    const b = formatRule46InvoiceNumber('ABCDEFGHIJ/', 10001, '2627');
    assert.ok(a.length <= 16);
    assert.ok(a.endsWith('10000'), `got ${a}`);
    assert.notEqual(a, b);
    assert.equal(a, 'ABCDEFG/26/10000', 'the prefix is cut, keeping its separator');
    // Every sequence up to a million stays distinct for a long prefix.
    const seen = new Set<string>();
    for (let seq = 1; seq <= 1_000_000; seq += 7) seen.add(formatRule46InvoiceNumber('VERYLONGPREFIX/', seq, '2627'));
    assert.equal(seen.size, Math.ceil(1_000_000 / 7));
  }
);

test('CT-TAX-13 (pins current behaviour) sequence is padded to four digits, not six', () => {
  // Open decision: the doc comment on formatRule46InvoiceNumber gives
  // "SLI/2627/000042" (six digits) but the code pads to four. Align one with the other.
  assert.equal(formatRule46InvoiceNumber('SLI/', 42, '2627'), 'SLI/2627/0042');
  assert.equal(formatRule46InvoiceNumber('SLI/', 1), 'SLI/2627/0001');
});

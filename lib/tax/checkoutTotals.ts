import type { CartItem, SystemSettings } from '@/types';

/**
 * The register's checkout total. pos_checkout recomputes this total and refuses the sale if
 * it differs by even one paisa, so every step here mirrors that function exactly
 * (supabase/migrations/00029_exact_checkout_discount.sql), using whole paise rather than
 * floating-point rupees:
 *
 *   subtotal       = sum of unit price x quantity
 *   order discount = round(subtotal x discount% / 100)                       to the paisa
 *   line discount  = round(line total x order discount / subtotal)            to the paisa
 *   CGST = SGST    = sum over lines of round((line total - line discount) x rate / 200)
 *   total          = subtotal - discounts + 2 x CGST, rounded to the rupee when GST is on
 *                    and the outlet rounds
 *
 * Every rounding is half up, like PostgreSQL's round() on positive numbers.
 */
export interface CheckoutTotals {
  grossSubtotal: number;
  discountTotal: number;
  taxableValue: number;
  cgstTotal: number;
  sgstTotal: number;
  taxTotal: number;
  preRoundingTotal: number;
  roundingAdjustment: number;
  grandTotal: number;
}

/** Rupees to whole paise. Prices carry at most two decimals, so rounding only removes float noise. */
const toPaise = (rupees: number) => BigInt(Math.round(rupees * 100));
const toRupees = (paise: bigint) => Number(paise) / 100;

/** A fraction with up to four decimals as numerator over 10 000 (for discount % and GST rate). */
const SCALE = BigInt(10000);
const scaled = (value: number) => BigInt(Math.round(value * 10000));

/** numerator / denominator rounded half up, for a non-negative numerator and positive denominator. */
const divideRounded = (numerator: bigint, denominator: bigint) =>
  (numerator * BigInt(2) + denominator) / (denominator * BigInt(2));

const ZERO = BigInt(0);
const HUNDRED = BigInt(100);

export function calculateCheckoutTotals(
  items: CartItem[],
  discountPercent: number,
  settings: Pick<SystemSettings, 'isGstEnabled' | 'gstRate' | 'roundingStrategy'>,
  // Accepted for existing callers; intra-state supply is assumed, as in pos_checkout.
  _stateCode?: string,
): CheckoutTotals {
  const isGstEnabled = settings.isGstEnabled !== false;
  const rate = isGstEnabled ? scaled(settings.gstRate ?? 5) : ZERO;
  const roundToRupee = isGstEnabled && (settings.roundingStrategy ?? 'round_half_up') !== 'none';

  const lineTotals = items.map((item) => toPaise(item.unitPrice) * BigInt(item.quantity));
  const subtotal = lineTotals.reduce((sum, line) => sum + line, ZERO);
  const orderDiscount = divideRounded(subtotal * scaled(discountPercent), HUNDRED * SCALE);

  let discount = ZERO;
  let cgst = ZERO;
  for (const line of lineTotals) {
    const lineDiscount = subtotal === ZERO ? ZERO : divideRounded(line * orderDiscount, subtotal);
    discount += lineDiscount;
    const taxable = line > lineDiscount ? line - lineDiscount : ZERO;
    cgst += divideRounded(taxable * rate, BigInt(200) * SCALE);
  }

  const taxable = subtotal - discount;
  const preRounding = taxable + cgst * BigInt(2);
  const total = roundToRupee ? divideRounded(preRounding, HUNDRED) * HUNDRED : preRounding;

  return {
    grossSubtotal: toRupees(subtotal),
    discountTotal: toRupees(discount),
    taxableValue: toRupees(taxable),
    cgstTotal: toRupees(cgst),
    sgstTotal: toRupees(cgst),
    taxTotal: toRupees(cgst * BigInt(2)),
    preRoundingTotal: toRupees(preRounding),
    roundingAdjustment: toRupees(total - preRounding),
    grandTotal: toRupees(total),
  };
}

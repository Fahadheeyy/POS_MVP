/**
 * GSTIN checks for business (B2B) invoices. The database applies the same rule
 * (public.is_valid_gstin in migration 00033); keep the two in step.
 */
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** Upper-cases and strips spaces, as cashiers often type a GSTIN in groups. */
export function normalizeGstin(value: string): string {
  return value.replace(/\s+/g, '').toUpperCase();
}

/** The check character for the first 14 characters of a GSTIN. */
export function gstinCheckCharacter(first14: string): string {
  let total = 0;
  for (let i = 0; i < 14; i += 1) {
    const weighted = ALPHABET.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2);
    total += Math.floor(weighted / 36) + (weighted % 36);
  }
  return ALPHABET[(36 - (total % 36)) % 36];
}

/** True for a well-formed GSTIN whose last character matches its check character. */
export function isValidGstin(value: string): boolean {
  return GSTIN_PATTERN.test(value) && gstinCheckCharacter(value.slice(0, 14)) === value[14];
}

/**
 * True when the value has the GSTIN layout (the same check as the chk_gstin_format table
 * constraint). Outlet registrations use this; customer GSTINs also need isValidGstin.
 */
export function hasGstinFormat(value: string): boolean {
  return GSTIN_PATTERN.test(value);
}

export type ProductIdentifierInput = {
  mpn?: string | null;
  reference_number?: string | null;
};

/**
 * Returns the MPN sent to Google Merchant Center.
 *
 * A deliberately entered MPN takes priority. When it is absent, the public
 * product reference/model number is the safest automatic fallback because it
 * already identifies the exact product model.
 */
export function resolveProductMpn(product: ProductIdentifierInput): string | null {
  return product.mpn?.trim() || product.reference_number?.trim() || null;
}

// Apex does not manufacture the gear. Never substitute an internal SKU,
// automatically generated dashboard code or unverified family reference.
export function apexMpn(value?: string | null) {
  if (typeof value !== "string") return;
  const code = value.trim();
  if (!code || code.length > 70 || /[<>\u0000-\u001f\u007f]/.test(code) || !/[\p{L}\p{N}]/u.test(code)) return;
  if (/^(?:AR-\d+-\d+|N[/. ]?A|none|null|unknown|not available|tbd|0+|placeholder|test)$/i.test(code)) return;
  if (/^(?:MPN|[A-Z]{2,4}-[A-Z0-9]{1,8})-[A-F0-9]{4}$/.test(code)) return;
  return code;
}

export { isValidMerchantGtin, getKarivMerchantIdentifiers } from "./kariv-watch-identifiers.js";

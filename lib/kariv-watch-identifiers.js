/** @param {unknown} value */
export function isValidMerchantGtin(value) {
  if (typeof value !== "string" || !/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(value) || /^0+$/.test(value)) return false;
  // GS1 prefixes are expressed using EAN numbering. UPC-A omits a leading
  // zero; GTIN-14 prepends a packaging indicator ahead of the company prefix.
  const prefix = value.length === 12 ? "0" + value : value.length === 14 ? value.slice(1) : value;
  if (/^(?:02|04|05|2|98|99)/.test(prefix)) return false;
  const sum = Array.from(value).reverse().reduce((total, digit, position) =>
    total + Number(digit) * (position % 2 === 0 ? 1 : 3), 0);
  return sum % 10 === 0;
}

/** @param {unknown} value */
function manufacturerCode(value) {
  if (typeof value !== "string") return null;
  const code = value.trim();
  if (!code || code.length > 70 || /[<>\u0000-\u001f\u007f]/.test(code) ||
      !/[\p{L}\p{N}]/u.test(code) || /^(?:n[/. ]?a\.?|none|null|unknown|not (?:available|specified)|unbekannt|nicht angegeben|nicht bekannt|keine angabe|neuvedeno|tbd|test|placeholder|0+)$/i.test(code)) return null;
  return code;
}

/**
 * @param {{ gtin?: unknown, mpn?: unknown, reference_number?: unknown, brand?: string | null }} product
 * @param {string | null | undefined} [brand]
 * @returns {{ gtin: string | null, mpn: string | null, identifierExists: "yes" | null }}
 */
export function getKarivMerchantIdentifiers(product, brand = product.brand) {
  const gtin = isValidMerchantGtin(product.gtin) ? String(product.gtin) : null;
  const reference = manufacturerCode(product.reference_number);
  const explicit = manufacturerCode(product.mpn);
  // The former dashboard generator appended four random hex digits to an
  // uppercase base of at most 12 characters. A separately entered watch
  // reference is evidence even when the genuine model has that same format.
  const possiblyGenerated = explicit && /^(?:MPN|[A-Z]{2,4}-[A-Z0-9]{1,8})-[A-F0-9]{4}$/.test(explicit);
  const mpn = possiblyGenerated ? reference : explicit || reference;
  // A missing value in our catalogue does not establish that its manufacturer
  // never assigned an identifier. Leave unknown status unspecified.
  return { gtin, mpn, identifierExists: gtin || (mpn && manufacturerCode(brand)) ? "yes" : null };
}

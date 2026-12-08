/** @typedef {{ currency: string, price: number | null, sale_price: number | null, status: string }} ListingPrice */

export const KARIV_EUR_LISTING_MESSAGE =
  "New Kariv watches, price changes and newly published listings must use EUR.";

/**
 * @param {ListingPrice} next
 * @param {ListingPrice | null} [previous]
 * @returns {string | null}
 */
export function karivListingPriceError(next, previous) {
  const proposed = next.currency?.trim().toUpperCase() ?? "";
  const current = previous?.currency?.trim().toUpperCase();
  if (proposed !== "EUR") {
    const unchanged = previous && proposed === current &&
      next.price === previous.price && next.sale_price === previous.sale_price &&
      (next.status !== "active" || previous.status === "active");
    return unchanged ? null : KARIV_EUR_LISTING_MESSAGE;
  }
  if (previous && current !== "EUR") {
    if (previous.price !== null && (next.price === null || next.price === previous.price)) {
      return "Enter a replacement regular price in EUR. Changing the currency label alone would reuse the old price.";
    }
    if (previous.sale_price !== null && next.sale_price === previous.sale_price) {
      return "Enter a replacement sale price in EUR or clear the sale price.";
    }
  }
  return null;
}

/**
 * Keep omitted fields on an imported historic listing. Clearing a supplied
 * sale price is intentional; omitting its column keeps the original amount.
 * @param {Record<string, unknown>} raw
 * @param {import("./types").Product | null} previous
 * @returns {Record<string, unknown>}
 */
export function karivImportFields(raw, previous) {
  const historic = previous && previous.currency?.trim().toUpperCase() !== "EUR";
  const fields = historic ? { ...previous, ...raw } : { ...raw };
  if (historic) {
    for (const relation of ["brand", "family", "category", "collection"]) {
      if (!(relation + "_id" in raw) && (raw[relation + "_name"] || raw[relation + "_slug"])) {
        delete fields[relation + "_id"];
      }
    }
    if (!String(raw.status ?? "").trim()) fields.status = previous.status;
  }
  if (!String(raw.currency ?? "").trim()) fields.currency = previous?.currency ?? "EUR";
  return fields;
}

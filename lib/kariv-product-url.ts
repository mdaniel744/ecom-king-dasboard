/** Keep this single-segment rule in sync with Kariv's storefront productSlug. */
function isRouteSegment(value: string | null | undefined): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value &&
    value !== "." && value !== ".." && !/[%/?#\\]/.test(value) &&
    [...value].every((character) => character.charCodeAt(0) >= 32);
}

export function karivProductUrl(product: { id: string; slug: string | null }, germanSlug?: string | null): string {
  const slug = [germanSlug, product.slug, product.id].find(isRouteSegment);
  if (!slug) throw new Error("Missing valid Kariv product identifier.");
  return `https://24kariv.com/product/${encodeURIComponent(slug)}`;
}

type KarivMerchantRow = {
  status?: unknown;
  stock_quantity?: unknown;
  attributes?: Record<string, unknown> | null;
};

// Kariv publishes approved listings by setting status to active. Its
// separate Authentication attribute describes the watch, not publication.
export function karivEligibilityIssue(product: KarivMerchantRow): string | null {
  if (product.status !== "active") return "Only published, active watches may be submitted.";
  const quantity = product.stock_quantity;
  if (typeof quantity !== "number" || !Number.isSafeInteger(quantity) || quantity <= 0) {
    return "The watch has no confirmed stock available.";
  }
  const availability = product.attributes?.Availability;
  if (availability == null) return null;
  if (typeof availability === "string" && ["", "in stock", "in_stock", "in-stock"].includes(availability.trim().toLowerCase())) {
    return null;
  }
  return "The listing is marked unavailable.";
}

export function isKarivEligible(product: KarivMerchantRow): boolean {
  return karivEligibilityIssue(product) === null;
}

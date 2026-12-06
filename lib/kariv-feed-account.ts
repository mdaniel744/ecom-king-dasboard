import { createHash } from "node:crypto";

export function karivFeedAccount(
  configured = process.env.KARIV_GMC_ACCOUNT_MODE || "standard",
  dealer = process.env.KARIV_GMC_SINGLE_SELLER_ID,
) {
  const mode = configured === "unconfirmed" ? "standard" : configured;
  if (mode !== "multi-seller" && mode !== "single-seller" && mode !== "standard") {
    throw new Error("Invalid KARIV_GMC_ACCOUNT_MODE.");
  }
  if (mode === "single-seller" && !dealer?.trim()) throw new Error("Set KARIV_GMC_SINGLE_SELLER_ID for a single-seller feed.");
  return { mode, dealerId: mode === "single-seller" ? dealer!.trim() : null };
}

// Public, case-sensitive, at most 50 ASCII characters. Hash every seller,
// including historical IDs, so raw authentication identifiers stay private.
export function externalKarivSellerId(dealerId: string) {
  return "kariv-" + createHash("sha256").update(dealerId).digest("base64url");
}

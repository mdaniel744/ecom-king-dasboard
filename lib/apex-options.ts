import { isValidMerchantGtin } from "./kariv-watch-identifiers.js";
import { APEX_STORE_ID as APEX_STORE } from "./tenant-ids.js";

export { APEX_STORE };

type Option = {
  id: string; sku: string; path: string; available: boolean; price: number;
  gtin?: string; mpn?: string; gender?: string; ageGroup?: string; category?: string;
  size?: string; system?: string; shipping: string;
  variantOption?: { name: string; value: string }; groupTitle?: string;
};

function validText(value: unknown, max = 250): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
}

// Only read from the fixed public endpoint. ECOM owns physical stock while the
// storefront also accounts for reservations, orders and checkout readiness.
export async function apexOptions(storeId: string, domain: string | null, locale: string, market: string) {
  if (storeId !== APEX_STORE) return null;
  if (!/^(?:https:\/\/)?(?:www\.)?apexrelaysports\.com\/?$/i.test(domain || "") || locale !== "en" || market !== "US") {
    throw new Error("Unexpected Apex Relay market");
  }
  const res = await fetch("https://www.apexrelaysports.com/api/merchant/variants", {
    headers: { Accept: "application/json" }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(14000),
  });
  if (!res.ok) throw new Error("Apex Relay availability unavailable");
  const data = await res.json();
  if (data.storeId !== APEX_STORE || !Array.isArray(data.variants) || !data.variants.length) {
    throw new Error("Missing Apex Relay variants");
  }
  const variants = new Map<string, Option>();
  const skus = new Set<string>();
  for (const v of data.variants as Option[]) {
    if (!v || !validText(v.id) || typeof v.available !== "boolean" || !Number.isSafeInteger(v.price) || v.price <= 0 ||
      variants.has(v.id) || !validText(v.sku) || skus.has(v.sku) || !/^AR-\d+-\d+$/.test(v.sku) ||
      !validText(v.path, 2048) || !/^\/products\/[a-z0-9-]+\?variant=AR-\d+-\d+$/.test(v.path) || !v.path.endsWith("=" + v.sku) ||
      (v.variantOption !== undefined && (!validText(v.variantOption?.name) || !validText(v.variantOption?.value) ||
        !validText(v.groupTitle, 150)))) {
      throw new Error("Invalid Apex Relay variant");
    }
    skus.add(v.sku);
    variants.set(v.id, { ...v, available: data.checkout === true && v.available });
  }
  return variants;
}

// Keep leading zeroes. An unknown barcode does not mean none was assigned.
export function apexGtin(value?: string | null) {
  const id = typeof value === "string" ? value.trim() : undefined;
  return isValidMerchantGtin(id) ? id : undefined;
}

export function apexAttributes(saved: Record<string, string>, variant: Option) {
  const attrs = { ...saved };
  const keys = Object.keys(attrs).map(k => k.toLowerCase().replace(/[ _-]/g, ""));
  if (variant.gender && !keys.includes("gender")) attrs.Gender = variant.gender;
  if (variant.ageGroup && !keys.includes("agegroup")) attrs["Age group"] = variant.ageGroup;
  return attrs;
}

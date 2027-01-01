import type { Product, Store } from "@/lib/types";
import { stripHtml } from "@/lib/html";
import { apexMpn, getKarivMerchantIdentifiers, isValidMerchantGtin, resolveProductMpn } from "@/lib/product-identifiers";
import { merchantApparelIssues } from "@/lib/merchant-apparel";
import { getMerchantFeedMarkets, isApexMerchantStore, isKarivMerchantStore } from "@/lib/merchant-locales";
import { karivEligibilityIssue } from "@/lib/kariv-gmc-policy";

export type RuleSeverity = "error" | "warning";

export type RuleIssue = {
  field: string;
  code: string;
  message: string;
  severity: RuleSeverity;
};

const PROMOTIONAL_PATTERNS = [
  /free shipping/i,
  /\d+%\s*off/i,
  /\bsale\b/i,
  /best price/i,
  /\bdiscount/i,
  /buy now/i,
  /limited time/i,
  /\bguarantee/i,
  /lowest price/i,
  /clearance/i,
];

function isShoutingCaps(text: string): boolean {
  const letters = text.replace(/[^a-zA-Z]/g, "");
  if (letters.length < 6) return false;
  return letters === letters.toUpperCase() && letters !== letters.toLowerCase();
}

function findPromotionalMatch(text: string): string | null {
  for (const pattern of PROMOTIONAL_PATTERNS) {
    const match = text.match(pattern);
    if (match) return match[0];
  }
  return null;
}

function isValidGtin(raw: string): boolean {
  const digits = raw.replace(/[\s-]/g, "");
  if (!/^\d+$/.test(digits)) return false;
  return [8, 12, 13, 14].includes(digits.length);
}

/**
 * Store-level setup required before ANY product from this store can sync —
 * independent of any single product's data. Checked once per store (e.g. a
 * page-level banner) rather than re-derived per product row, since the fix
 * for all of these lives in Settings, not on a product.
 */
export function checkStoreMerchantConfig(store: Store): RuleIssue[] {
  // Kariv's XML feed uses its canonical storefront URL and scheduled fetch.
  if (isKarivMerchantStore(store)) {
    return getMerchantFeedMarkets(store).length ? [] : [{
      field: "store",
      code: "missing_german_market",
      message: "Enable Germany in Delivery Markets to activate the German XML feed.",
      severity: "error",
    }];
  }
  const issues: RuleIssue[] = [];

  if (!store.domain) {
    issues.push({
      field: "store",
      code: "missing_domain",
      message: "No domain set — add one in Settings to build product links.",
      severity: "error",
    });
  }

  // Apex Relay uses a public XML feed. It needs no API account or data source in ECOM.
  if (isApexMerchantStore(store)) return issues;

  if (!store.google_merchant_id) {
    issues.push({
      field: "store",
      code: "missing_merchant_account",
      message: "No Merchant Center account ID set — add one in Settings before syncing.",
      severity: "error",
    });
  }

  if (!store.google_merchant_datasource_id) {
    issues.push({
      field: "store",
      code: "missing_datasource",
      message: "No Merchant Center data source ID set — add one in Settings before syncing.",
      severity: "error",
    });
  }

  return issues;
}

/**
 * Pre-flight checks modeled on Google's product data specification, run
 * before a product is submitted to Merchant Center. "error" issues block
 * the sync; "warning" issues are shown but don't block, since they're
 * judgment calls Google might still accept. Includes store-level config
 * issues (see checkStoreMerchantConfig) so a single call here always
 * reflects the full truth of whether this product can sync right now.
 * https://support.google.com/merchants/answer/7052112
 */
type MerchantRuleProduct = Pick<Product,
  "status" | "stock_quantity" | "attributes" | "name" | "description" | "price" |
  "currency" | "images" | "gtin" | "brand" | "mpn" | "reference_number"
>;

export function checkProductForMerchant(product: MerchantRuleProduct, store: Store): RuleIssue[] {
  const storeIssues = checkStoreMerchantConfig(store);
  const kariv = isKarivMerchantStore(store);
  const apex = isApexMerchantStore(store);
  const effectiveMpn = apex ? apexMpn(product.mpn) : kariv ? getKarivMerchantIdentifiers(product).mpn : resolveProductMpn(product);

  if (product.status !== "active") {
    return [
      ...storeIssues,
      {
        field: "status",
        code: "not_active",
        message:
          product.status === "draft"
            ? "Status is Draft — set to Active before syncing. Google only shows products that are ready to sell."
            : "Status is Archived — this product is off sale. Reactivate it to Active if you want to sync it again.",
        severity: "error",
      },
    ];
  }

  const issues: RuleIssue[] = [...storeIssues];
  if (kariv) {
    const reason = karivEligibilityIssue(product);
    if (reason) issues.push({ field: "stock_quantity", code: "unavailable_watch", message: reason, severity: "error" });
  }
  for (const issue of merchantApparelIssues(product.attributes)) {
    issues.push({ field: `google_${issue.field}`, code: `invalid_apparel_${issue.field}`, message: issue.message, severity: "error" });
  }

  if (!product.name?.trim()) {
    issues.push({
      field: "name",
      code: "missing_title",
      message: "Title is required.",
      severity: "error",
    });
  } else {
    if (product.name.length > 150) {
      issues.push({
        field: "name",
        code: "title_too_long",
        message: `Title is ${product.name.length} characters — Google's limit is 150.`,
        severity: "error",
      });
    }
    if (isShoutingCaps(product.name)) {
      issues.push({
        field: "name",
        code: "title_all_caps",
        message: "Title is in ALL CAPS — Google disapproves of this.",
        severity: "warning",
      });
    }
    const promo = findPromotionalMatch(product.name);
    if (promo) {
      issues.push({
        field: "name",
        code: "title_promotional_text",
        message: `Title contains promotional language ("${promo}") — Google often flags this in titles.`,
        severity: "warning",
      });
    }
  }

  // description is rich-text HTML; every check here (length limit, caps,
  // promotional language) is about what Google actually sees once we strip
  // markup before sending it, not the raw HTML byte count.
  const plainDescription = stripHtml(product.description ?? "");
  if (!plainDescription.trim()) {
    issues.push({
      field: "description",
      code: "missing_description",
      message: "No description set — Google strongly recommends one for approval and ranking.",
      severity: "warning",
    });
  } else {
    if (plainDescription.length > 5000) {
      issues.push({
        field: "description",
        code: "description_too_long",
        message: `Description is ${plainDescription.length} characters — Google's limit is 5000.`,
        severity: "error",
      });
    }
    if (isShoutingCaps(plainDescription)) {
      issues.push({
        field: "description",
        code: "description_all_caps",
        message: "Description is in ALL CAPS — Google disapproves of this.",
        severity: "warning",
      });
    }
    const promo = findPromotionalMatch(plainDescription);
    if (promo) {
      issues.push({
        field: "description",
        code: "description_promotional_text",
        message: `Description contains promotional language ("${promo}") — Google often flags this.`,
        severity: "warning",
      });
    }
  }

  if (product.price == null || product.price <= 0) {
    issues.push({
      field: "price",
      code: "missing_price",
      message: "A price greater than 0 is required.",
      severity: "error",
    });
  }

  if (!/^[A-Z]{3}$/.test(product.currency ?? "")) {
    issues.push({
      field: "currency",
      code: "invalid_currency",
      message: `Currency "${product.currency}" doesn't look like a valid 3-letter ISO code (e.g. USD, EUR).`,
      severity: "warning",
    });
  }

  if (!product.images?.length) {
    issues.push({
      field: "images",
      code: "missing_image",
      message: "At least one product image is required.",
      severity: "error",
    });
  }

  if (product.gtin) {
    if (!(kariv || apex ? isValidMerchantGtin(product.gtin) : isValidGtin(product.gtin))) {
      issues.push({
        field: "gtin",
        code: "invalid_gtin",
        message: kariv || apex
          ? "Check the manufacturer's GTIN. It must contain 8, 12, 13 or 14 digits, have a valid check digit, and use an eligible GS1 prefix."
          : "GTIN should be 8, 12, 13, or 14 digits (UPC, EAN, JAN, ISBN-13, or ITF-14), no dashes or spaces.",
        severity: kariv ? "warning" : "error",
      });
    }
  } else if (!(product.brand && effectiveMpn)) {
    issues.push({
      field: "gtin",
      code: "no_identifier",
      message: apex
        ? "Check the exact variant’s manufacturer identifiers. The XML feed also checks verified storefront codes and omits unknown values."
        : kariv
        ? "Check the manufacturer's identifiers for this watch. Supply its GTIN or its brand and documented part number when available."
        : "No GTIN, and no Brand+MPN pair, set - Google requires one of these, or the product must be explicitly marked as having no identifier. We'll mark it as having none, which can limit ad formats.",
      severity: "warning",
    });
  }

  return issues;
}

export function hasBlockingIssues(issues: RuleIssue[]): boolean {
  return issues.some((issue) => issue.severity === "error");
}

import type { Product } from "./types.ts";
import { karivProductUrl } from "./kariv-product-url.ts";
import { MERCHANT_TEXT_FIELDS, merchantText, merchantTextDigest } from "./kariv-merchant-text-origin.ts";
import { isKarivEligible } from "./kariv-gmc-policy.ts";
import { selectProductTranslationRows } from "./kariv-catalog-translations.js";
import { resolveListingDealerId } from "./kariv-marketplace-dealers.js";
import { germanPublicationDecision, listingSourceLocale } from "./kariv-german-publication.js";
import { merchantApparelIssues, readMerchantApparel } from "./merchant-apparel.ts";
import { getKarivMerchantIdentifiers, isValidMerchantGtin } from "./product-identifiers.ts";
import { externalKarivSellerId, type karivFeedAccount } from "./kariv-feed-account.ts";
import type { MerchantTranslationRow, TranslatedFields } from "./merchant-translations.ts";

export const KARIV_OFFER_TRANSLATION_FIELDS = [
  "name", "productTitle", "description", "productDescription", "short_description", "shortDescription", "slug", "google_title", "google_description",
  ...MERCHANT_TEXT_FIELDS.map((field) => "merchant_ai_" + field),
];

type KarivProduct = Product & { language?: string; source_locale?: string; source_language?: string };
type Offer = {
  text: TranslatedFields; product: Product; apparel: ReturnType<typeof readMerchantApparel>;
  identifiers: ReturnType<typeof getKarivMerchantIdentifiers>; externalSellerId: string | null;
};

// A dealer approval is necessary but the public seller must also have a name.
// An address in the company-name column does not identify the counterparty.
function identifiableSeller(name: string) {
  const value = name.normalize("NFKC").replace(/\s+/g, " ").trim();
  return /\p{L}/u.test(value) && !/^(?:dealer|seller|händler|unknown|unbekannt|n\/a|test|placeholder)$/iu.test(value)
    && !/^\d+[a-z]?\s+(?:quai|rue|avenue|boulevard|place|chemin|impasse|allée)\b/iu.test(value)
    && !/\b43\s*,?\s*quai\s+perrache\b/iu.test(value)
    && !/^\d{4,6}\s+\p{L}[\p{L} -]*$/u.test(value);
}

// Held until a dealer verifies the description against this particular watch.
// A clean Google override cannot fix a conflicting landing page.
const reviewListingIds = new Set([
  "cacafa00-9e0f-40e9-b67e-57fe011aad36", // IW500107
  "4cacce1b-7463-46c9-846a-b97e0841a87a", // Q622656J
]);
function needsCopyReview(id: string, ...values: string[]) {
  return reviewListingIds.has(id.toLowerCase()) ||
    values.some(value => /\bVP\s*:\s*\d|\uFFFD|â‚¬/iu.test(value));
}

const materials: Record<string, string> = {
  "steel": "Stahl", "stainless steel": "Edelstahl", "white gold": "Weißgold",
  "rose gold": "Roségold", "pink gold": "Roségold", "yellow gold": "Gelbgold",
  "gold": "Gold", "titanium": "Titan", "ceramic": "Keramik", "platinum": "Platin",
};
const dialColors: Record<string, string> = {
  black: "Schwarz", blue: "Blau", brown: "Braun", silver: "Silber", gray: "Grau", grey: "Grau",
  white: "Weiß", green: "Grün", red: "Rot", yellow: "Gelb", orange: "Orange", purple: "Violett",
  salmon: "Lachsfarben", pink: "Rosa", champagne: "Champagner", gold: "Gold",
  turquoise: "Türkis", "light blue": "Hellblau", oxblood: "Ochsenblutrot",
};

function watchApparel(attributes: Product["attributes"]) {
  const fields = readMerchantApparel(attributes);
  const raw = new Map(Object.entries(attributes || {}).filter(([,value]) => typeof value === "string")
    .map(([key, value]) => [key.trim().toLowerCase().replace(/[\s_-]+/g, ""), value.trim()]));
  // The generic Material on imports may be the strap. Only report a known case.
  const material = raw.get("casematerial") || raw.get("gehäusematerial") || "";
  fields.material = Object.hasOwn(materials, material.toLowerCase()) ? materials[material.toLowerCase()] : material;
  if (/^(?:unknown|unbekannt|n\/?a|none|nicht angegeben|platinium|[-–—]+)$/i.test(material)) fields.material = "";
  const color = raw.get("dialcolor") || raw.get("dialcolour") || raw.get("zifferblattfarbe") || fields.color.trim() || raw.get("farbe") || "";
  fields.color = color.split("/").map(part => {
    const shade = part.trim().toLowerCase();
    return Object.hasOwn(dialColors, shade) ? dialColors[shade] : part.trim();
  }).join("/");
  const gender = fields.gender || raw.get("geschlecht")?.toLowerCase() || "";
  const genders: Record<string, string> = { herren: "male", damen: "female", männer: "male", frauen: "female" };
  fields.gender = genders[gender] ?? gender;
  const age = fields.age_group || raw.get("altersgruppe")?.toLowerCase() || "";
  const ages: Record<string, string> = { erwachsene: "adult", erwachsen: "adult", kinder: "kids", kleinkinder: "toddler", säuglinge: "infant", neugeborene: "newborn" };
  fields.age_group = ages[age] ?? age;
  if (/^(?:unknown|unbekannt|n\/?a|none|nicht angegeben|mehrfarbig|multicolor|various|verschieden)$/i.test(fields.color)) fields.color = "";
  const errors = merchantApparelIssues(fields);
  for (const { field } of errors) fields[field] = "";
  return fields;
}

function countSkip(counts: Record<string, number>, reason: string) {
  counts[reason] = (counts[reason] || 0) + 1;
}

// Landing pages, checkout, inquiries and Merchant require a unique public watch.
// Pass all candidates for the requested canonical URLs, including zero stock.
export function selectKarivPublicListings(
  products: KarivProduct[],
  rows: MerchantTranslationRow[],
  dealers: Map<string, { company_name: string }>,
  brands: Map<string, string>,
) {
  const localized = new Map<string, Record<string, string>>();
  const ai = new Map<string, Set<string>>();
  for (const { row, field, locale } of selectProductTranslationRows(rows)) {
    const fields = localized.get(row.entity_id) ?? {};
    fields[field + "_" + locale] = row.value;
    localized.set(row.entity_id, fields);
    if (locale === "de" && row.translator === "ai") {
      const marked = ai.get(row.entity_id) ?? new Set<string>();
      marked.add(field + ":" + merchantText(row.value));
      ai.set(row.entity_id, marked);
    }
  }
  const skipped: Record<string, number> = {};
  const publicListings = [];
  const canonicalCounts = new Map<string, number>();
  for (const product of products) {
    const dealerId = resolveListingDealerId(product);
    const dealerName = dealers.get(dealerId)?.company_name;
    if (!dealerName) { countSkip(skipped, "ineligible_dealer"); continue; }

    const de = localized.get(product.id) ?? {};
    const sourceLocale = listingSourceLocale(product);
    const brand = product.brand_id ? brands.get(product.brand_id) : undefined;
    const listing = {
      ...de, id: product.id, isPublished: product.status === "active", dealerId, dealerName,
      productTitle: product.name, productDescription: product.description, sourceLocale,
      productTitle_de: de.productTitle_de, productDescription_de: de.productDescription_de,
      brand: brand || "", model: product.attributes?.Model, referenceNumber: product.reference_number,
      condition: product.attributes?.Condition, merchantCondition: product.condition,
      productImages: product.images, attributes: product.attributes, brandId: product.brand_id,
      collectionId: product.collection_id, shortDescription: product.short_description || "",
      updated_date: product.updated_at,
    };
    const publication = germanPublicationDecision(listing);
    if (!publication.images) { countSkip(skipped, publication.reason); continue; }
    const canonical = karivProductUrl(product, de.slug_de);
    canonicalCounts.set(canonical, (canonicalCounts.get(canonical) || 0) + 1);
    publicListings.push({ product, de, sourceLocale, listing, publication, canonical, generated: ai.get(product.id) });
  }
  const listings = new Map<string, typeof publicListings[number]>();
  for (const entry of publicListings) {
    if (canonicalCounts.get(entry.canonical)! > 1) countSkip(skipped, "ambiguous_canonical");
    else listings.set(entry.product.id, entry);
  }
  return { listings, skipped };
}

export function selectKarivOffers(
  products: KarivProduct[],
  rows: MerchantTranslationRow[],
  dealers: Map<string, { company_name: string }>,
  brands: Map<string, string>,
  checkoutDealers: ReadonlySet<string>,
  account: ReturnType<typeof karivFeedAccount>,
  destination: "api" | "xml" = "api",
) {
  // Building a file is independent of permission to write to a Google account.
  // A prepared marketplace file must always distinguish independent sellers.
  const includeSeller = account.mode === "multi-seller" ||
    (destination === "xml" && account.mode === "standard");
  const { listings, skipped } = selectKarivPublicListings(products, rows, dealers, brands);
  const offers = new Map<string, Offer>();
  const corrections: { id: string; title: string; fields: string[]; excluded: boolean }[] = [];
  for (const { product, de, sourceLocale, listing, publication, generated } of listings.values()) {
    if (!isKarivEligible(product)) { countSkip(skipped, "unavailable"); continue; }
    if (product.currency?.trim().toUpperCase() !== "EUR") { countSkip(skipped, "non_eur"); continue; }
    if (typeof product.price !== "number" || !Number.isFinite(product.price) || Number(product.price.toFixed(2)) <= 0) {
      countSkip(skipped, "missing_price"); continue;
    }
    if (!["new", "used", "refurbished"].includes(product.condition)) { countSkip(skipped, "merchant_condition"); continue; }
    if (account.dealerId && account.dealerId !== listing.dealerId) { countSkip(skipped, "other_seller"); continue; }
    const apparel = watchApparel(product.attributes);
    const identifiers = getKarivMerchantIdentifiers(product, listing.brand);
    const missing: string[] = (["color", "gender", "age_group"] as const).filter(field => !apparel[field]);
    if (!identifiableSeller(listing.dealerName)) missing.push("seller_identity");
    if (!checkoutDealers.has(listing.dealerId)) missing.push("checkout_unavailable");
    if (account.mode === "standard" && destination !== "xml") missing.push("account_unconfirmed");
    const warnings: string[] = [];
    if (product.gtin && !isValidMerchantGtin(product.gtin)) warnings.push("invalid_gtin");
    if (typeof product.mpn === "string" && product.mpn.trim() && identifiers.mpn !== product.mpn.trim()) warnings.push("verify_mpn");
    if (identifiers.identifierExists === null) warnings.push("verify_identifiers");

    // Explicit German Merchant overrides may differ from the display copy. A
    // stale translated override cannot resurrect a field cleared by the editor.
    const germanSource = /^de(?:[-_]|$)/i.test(sourceLocale || "");
    const override = (base: string | null, translated: string | undefined) =>
      base?.trim() ? merchantText(germanSource ? base : translated || "") : "";
    const titleOverride = override(product.google_title, de.google_title_de);
    const titleValid = titleOverride && !germanPublicationDecision({
      ...listing, sourceLocale: "", productTitle_de: titleOverride, productDescription_de: publication.description,
    }).reason;
    const name = titleValid ? titleOverride : merchantText(publication.title);
    const descOverride = override(product.google_description, de.google_description_de);
    const validOverride = descOverride && !germanPublicationDecision({
      ...listing, sourceLocale: "", productTitle_de: name, productDescription_de: descOverride,
    }).reason;
    const description = validOverride ? descOverride : merchantText(publication.description);
    if (needsCopyReview(product.id, publication.title, merchantText(publication.description), name, description)) {
      missing.push("copy_review");
    }
    const excluded = missing.length > 0;
    if (missing.length || warnings.length) corrections.push({ id: product.id, title: publication.title, fields: [...missing, ...warnings], excluded });
    if (excluded) { countSkip(skipped, missing[0]); continue; }
    const text = {
      name, description, short_description: null, slug: de.slug_de || "",
      generatedTitle: !!generated?.has((titleValid ? "google_title:" : "productTitle:") + name)
        || de[titleValid ? "merchant_ai_google_title_de" : "merchant_ai_name_de"] === merchantTextDigest(name),
      generatedDescription: !!generated?.has((validOverride ? "google_description:" : "productDescription:") + description)
        || de[validOverride ? "merchant_ai_google_description_de" : "merchant_ai_description_de"] === merchantTextDigest(description),
    };
    offers.set(product.id, { text, product: { ...product, images: publication.images }, apparel, identifiers,
      externalSellerId: includeSeller ? externalKarivSellerId(listing.dealerId) : null });
  }
  return { offers, skipped, corrections };
}

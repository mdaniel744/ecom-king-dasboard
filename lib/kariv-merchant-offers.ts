import type { Product } from "./types.ts";
import { karivProductUrl } from "./kariv-product-url.ts";
import { stripHtml } from "./html.ts";
import { isKarivEligible } from "./kariv-gmc-policy.ts";
import { selectProductTranslationRows } from "./kariv-catalog-translations.js";
import { resolveListingDealerId } from "./kariv-marketplace-dealers.js";
import { germanPublicationDecision, listingSourceLocale } from "./kariv-german-publication.js";
import type { MerchantTranslationRow, TranslatedFields } from "./merchant-translations.ts";

export const KARIV_OFFER_TRANSLATION_FIELDS = [
  "name", "productTitle", "description", "productDescription", "short_description", "shortDescription", "slug", "google_title", "google_description",
];

type KarivProduct = Product & { language?: string; source_locale?: string; source_language?: string };
type Offer = { text: TranslatedFields; product: Product };

function merchantText(value: string) {
  return stripHtml(value.replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, " "));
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
) {
  const { listings, skipped } = selectKarivPublicListings(products, rows, dealers, brands);
  const offers = new Map<string, Offer>();
  for (const { product, de, sourceLocale, listing, publication, generated } of listings.values()) {
    if (!isKarivEligible(product)) { countSkip(skipped, "unavailable"); continue; }
    if ((product.currency || "EUR").trim().toUpperCase() !== "EUR") { countSkip(skipped, "non_eur"); continue; }
    if (typeof product.price !== "number" || !Number.isFinite(product.price) || Number(product.price.toFixed(2)) <= 0) {
      countSkip(skipped, "missing_price"); continue;
    }
    if (!["new", "used", "refurbished"].includes(product.condition)) { countSkip(skipped, "merchant_condition"); continue; }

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
    const text = {
      name, description, short_description: null, slug: de.slug_de || "",
      generatedTitle: !!product.google_title && !!generated?.has("google_title:" + name),
      generatedDescription: !!product.google_description && !!generated?.has("google_description:" + description),
    };
    offers.set(product.id, { text, product: { ...product, images: publication.images } });
  }
  return { offers, skipped };
}

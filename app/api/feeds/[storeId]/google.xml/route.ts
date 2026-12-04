import { supabaseAdmin } from "@/lib/supabase-admin";
import { buildProductLink, getTranslationsByLocaleBatch } from "@/lib/google-merchant";
import { createMarketPriceConverter } from "@/lib/market-pricing";
import type { Product, Store } from "@/lib/types";
import { resolveProductMpn } from "@/lib/product-identifiers";
import { loadMerchantTranslationRows, MerchantTranslationError } from "@/lib/merchant-translations";
import { merchantApparelIssues, merchantApparelXml, readMerchantApparel } from "@/lib/merchant-apparel";
import { getMerchantFeedLocales, getMerchantFeedMarkets, isKarivMerchantStore } from "@/lib/merchant-locales";
import { isKarivEligible } from "@/lib/kariv-gmc-policy";
import { resolveListingDealerId } from "@/lib/kariv-marketplace-dealers";
import { loadKarivInventory, loadKarivRows } from "@/lib/kariv-public-inventory";
import { selectKarivOffers } from "@/lib/kariv-merchant-offers";
import type { TranslatedFields } from "@/lib/merchant-translations";
import { karivGmcQuotaThreshold } from "@/lib/kariv-gmc-guard";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ERROR_HEADERS = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" };

function escapeXml(str: string): string {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function xmlCharacters(value: string): string {
  return value.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "");
}

function cdata(str: string): string {
  return `<![CDATA[${xmlCharacters(str).replace(/\]\]>/g, "]]]]><![CDATA[>")}]]>`;
}

function formatPrice(amount: number, currency: string): string {
  return `${amount.toFixed(2)} ${currency}`;
}

function merchantTextXml(field: "title" | "description", value: string, generated: boolean | undefined): string {
  const content = cdata(value);
  if (generated) {
    return `<g:structured_${field}><g:digital_source_type>trained_algorithmic_media</g:digital_source_type><g:content>${content}</g:content></g:structured_${field}>`;
  }
  return `<g:${field}>${content}</g:${field}>`;
}

// Older watch imports use free-text values for optional Google attributes.
// Preserve their valid attributes without letting one invalid value break the file.
function karivApparelXml(attributes: Product["attributes"]) {
  const fields = readMerchantApparel(attributes);
  for (const issue of merchantApparelIssues(fields)) fields[issue.field] = "";
  return merchantApparelXml(fields);
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ storeId: string }> }
) {
  const { storeId } = await params;
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(storeId)) {
    return new Response("Invalid store ID.", { status: 400, headers: ERROR_HEADERS });
  }
  try {
    return await generateFeed(request, storeId.toLowerCase());
  } catch (error) {
    console.error("Merchant XML feed unavailable", { storeId, message: error instanceof Error ? error.message : "Database error" });
    return new Response(
      error instanceof MerchantTranslationError ? error.message : "Product feed temporarily unavailable. Please retry.",
      { status: 503, headers: { ...ERROR_HEADERS, "Retry-After": "60" } }
    );
  }
}

async function generateFeed(request: Request, storeId: string) {
  const { searchParams } = new URL(request.url);

  const { data: store, error: storeError } = await supabaseAdmin
    .from("stores")
    .select(
      "id, name, domain, google_content_language, enabled_locales, google_push_locales, google_feed_label, google_feed_labels, product_url_path, product_url_path_overrides, source_locale_has_prefix, vat_rates, market_currencies"
    )
    .eq("id", storeId)
    .maybeSingle();
  if (storeError) throw storeError;

  const kariv = isKarivMerchantStore({ id: storeId });
  if (!store || (!store.domain && !kariv)) {
    return new Response("Store not found or has no domain configured.", {
      status: 404,
      headers: ERROR_HEADERS,
    });
  }

  const allowedLocales = getMerchantFeedLocales(store, [
    store.google_content_language, ...(store.enabled_locales ?? []), ...(store.google_push_locales ?? []),
  ]).map((value) => value.trim().toLowerCase());
  const allowedMarkets = getMerchantFeedMarkets(store).map((value) => value.trim().toUpperCase());
  const market = (searchParams.get("market") || allowedMarkets[0] || "").trim().toUpperCase();
  const locale = (searchParams.get("locale") || allowedLocales[0] || "").trim().toLowerCase();
  if (!allowedLocales.includes(locale) || !allowedMarkets.includes(market) ||
      (kariv && (searchParams.getAll("locale").length > 1 || searchParams.getAll("market").length > 1))) {
    return new Response("This language or delivery market is not configured for the store.", { status: 400, headers: ERROR_HEADERS });
  }

  const inventory = kariv ? await loadKarivInventory(supabaseAdmin, storeId) : null;
  const products: Product[] = inventory?.products ?? [];
  for (let from = 0; !kariv; from += 500) {
    const { data, error } = await supabaseAdmin
      .from("products")
      .select("*")
      .eq("store_id", storeId)
      .eq("status", "active")
      .not("price", "is", null)
      .order("created_at", { ascending: false })
      .order("id")
      .range(from, from + 499);
    if (error || !data) throw error ?? new Error("Product lookup returned no data.");
    products.push(...data as Product[]);
    if (data.length < 500) break;
  }

  const categoryQuery = () => supabaseAdmin.from("categories").select("id, name, parent_id").eq("store_id", storeId);
  const { data: categories, error: categoryError } = kariv
    ? { data: await loadKarivRows((after) => {
      const query = categoryQuery();
      return (after ? query.gt("id", after) : query).order("id").limit(500);
    }), error: null }
    : await categoryQuery();
  if (categoryError) throw categoryError;

  const categoryMap = new Map((categories ?? []).map((c) => [c.id, c]));
  const categoryNames = new Map<string, string>();
  if (locale === store.google_content_language.trim().toLowerCase()) {
    for (const category of categories ?? []) categoryNames.set(category.id, category.name);
  } else {
    const categoryTranslations = await loadMerchantTranslationRows(
      (categories ?? []).map((category) => category.id),
      async (ids, from, to) => await supabaseAdmin.from("translations")
        .select("entity_id,locale,field_name,value", { count: "exact" })
        .eq("store_id", storeId).eq("entity_type", "category")
        .eq("locale", locale).eq("field_name", "name")
        .in("entity_id", ids).order("id").range(from, to)
    );
    for (const row of categoryTranslations) {
      if (row.value.trim()) categoryNames.set(row.entity_id, row.value.trim());
    }
  }

  function breadcrumb(categoryId: string | null): string | null {
    if (!categoryId) return null;
    const cat = categoryMap.get(categoryId);
    const name = categoryNames.get(categoryId);
    if (!cat || !name) return null;
    const parentName = cat.parent_id ? categoryNames.get(cat.parent_id) : null;
    return parentName ? `${parentName} > ${name}` : name;
  }

  const storeUrl = kariv ? "https://24kariv.com/" : store.domain.startsWith("http")
    ? store.domain
    : `https://${store.domain}`;

  const brands = inventory?.brands ?? new Map<string, string>();
  const feedText = new Map<string, TranslatedFields>();
  let skipped: Record<string, number> = {};
  let dealerInventoryCount = 0;
  let translatedProducts: Product[];
  if (inventory) {
    const { dealers, translations } = inventory;
    dealerInventoryCount = products.filter((product) => dealers.has(resolveListingDealerId(product)) && isKarivEligible(product)).length;
    const selected = selectKarivOffers(products, translations, dealers, brands);
    skipped = selected.skipped;
    translatedProducts = Array.from(selected.offers.values(), ({ product, text }) => {
      feedText.set(product.id, text);
      return product;
    });
  } else {
    const eligible = products.filter((p) => p.images?.length > 0);
    const translations = await getTranslationsByLocaleBatch(store as Store, eligible, [locale]);
    for (const p of eligible) {
      const fields = translations.get(p.id)?.get(locale);
      if (fields) feedText.set(p.id, fields);
    }
    const missing = eligible.length - feedText.size;
    if (missing) {
      throw new MerchantTranslationError(`Feed paused: ${missing} product(s) need a ${locale} title or description translation. Complete these translations and retry; source-language content has not been substituted.`);
    }
    translatedProducts = eligible;
  }
  const converter = kariv ? null : await createMarketPriceConverter(
    market, store as Store, translatedProducts.map((p) => p.currency)
  );

  const items = translatedProducts.flatMap((p: Product) => {
      const text = feedText.get(p.id)!;
      const link = buildProductLink(store as Store, p, locale, text.slug);
      const effectiveMpn = resolveProductMpn(p);
      const brand = (p.brand_id && brands.get(p.brand_id)) || p.brand;
      const hasIdentifier = Boolean(p.gtin || (brand && effectiveMpn));
      const productType = breadcrumb(p.category_id);
      const additionalImages = (p.images ?? []).slice(1, 10);
      const priceForFeed = (amount: number) => converter ? converter.convert(amount, p.currency) : { amount, currency: "EUR" };
      const marketPrice = priceForFeed(p.price!);
      if (kariv && Number(marketPrice.amount.toFixed(2)) <= 0) return [];
      const sale = p.sale_price && (!kariv || (p.sale_price > 0 && p.sale_price < p.price!))
        ? priceForFeed(p.sale_price) : null;
      const marketSalePrice = sale && (!kariv || (Number(sale.amount.toFixed(2)) > 0 &&
        Number(sale.amount.toFixed(2)) < Number(marketPrice.amount.toFixed(2)))) ? sale : null;

      return `
  <item>
    <g:id>${escapeXml(p.id)}</g:id>
    ${merchantTextXml("title", text.name, text.generatedTitle)}
    ${merchantTextXml("description", text.description, text.generatedDescription)}
    ${!kariv || p.family_id ? `<g:item_group_id>${escapeXml(p.family_id ?? p.id)}</g:item_group_id>` : ""}
    ${kariv ? `<g:link>${escapeXml(link)}</g:link>` : `<link>${escapeXml(link)}</link>`}
    ${productType ? `<g:product_type>${cdata(productType)}</g:product_type>` : ""}
    ${p.google_product_category ? `<g:google_product_category>${cdata(p.google_product_category)}</g:google_product_category>` : kariv ? "" : "<g:google_product_category/>"}
    <g:image_link>${escapeXml(p.images[0])}</g:image_link>
    <g:condition>${p.condition}</g:condition>
    <g:availability>${p.status === "active" ? "in_stock" : "out_of_stock"}</g:availability>
    <g:price>${escapeXml(formatPrice(marketPrice.amount, marketPrice.currency))}</g:price>
    ${marketSalePrice ? `<g:sale_price>${escapeXml(formatPrice(marketSalePrice.amount, marketSalePrice.currency))}</g:sale_price>` : ""}
    ${p.gtin ? `<g:gtin>${escapeXml(p.gtin)}</g:gtin>` : ""}
    ${effectiveMpn ? `<g:mpn>${escapeXml(effectiveMpn)}</g:mpn>` : kariv ? "" : "<g:mpn/>"}
    ${brand ? `<g:brand>${escapeXml(brand)}</g:brand>` : ""}
    ${kariv ? karivApparelXml(p.attributes) : merchantApparelXml(p.attributes)}
    <g:canonical_link>${escapeXml(link)}</g:canonical_link>
    ${additionalImages.map((img: string) => `<g:additional_image_link>${escapeXml(img)}</g:additional_image_link>`).join("\n    ")}
    <g:identifier_exists>${hasIdentifier ? "yes" : "no"}</g:identifier_exists>
  </item>`;
  });

  if (kariv) {
    const threshold = karivGmcQuotaThreshold();
    const exceeded = items.length > threshold;
    const unexpectedlyEmpty = dealerInventoryCount > 0 && !items.length;
    const metrics = {
      event: exceeded ? "kariv_gmc_quota_exceeded" : unexpectedlyEmpty ? "kariv_gmc_xml_empty" : "kariv_gmc_xml_generated",
      scanned: products.length, generated: items.length, emitted: exceeded ? 0 : items.length,
      skipped: products.length - items.length, exclusions: skipped, threshold,
    };
    if (exceeded) {
      console.error(JSON.stringify(metrics));
      throw new Error("German XML feed exceeds GMC_QUOTA_THRESHOLD.");
    }
    if (unexpectedlyEmpty) console.warn(JSON.stringify(metrics));
    else console.info(JSON.stringify(metrics));
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss xmlns:g="http://base.google.com/ns/1.0" xmlns:c="http://base.google.com/cns/1.0" version="2.0">
<channel>
<title>${cdata(store.name)}</title>
<link>${cdata(storeUrl)}</link>
<language>${escapeXml(locale)}</language>
<description>${cdata(`Product feed for ${store.name} — ${locale} / ${market}`)}</description>
${items.join("")}
</channel>
</rss>`;

  // A single pasted control character in a description can invalidate the entire RSS file.
  const safeXml = kariv ? xmlCharacters(xml) : xml;
  return new Response(safeXml, {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Content-Language": locale,
      "Cache-Control": "no-store",
    },
  });
}

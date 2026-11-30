// node scripts/audit-merchant-feed-languages.mjs [--base=https://...] [--verify] [--inventory] [--details]
import { existsSync } from "node:fs";
import { SaxesParser } from "saxes";
import { KARIV_GLAMOUR_STORE_ID } from "../lib/tenant-ids.js";

const storeId = KARIV_GLAMOUR_STORE_ID;
const base = process.argv.find((arg) => arg.startsWith("--base="))?.slice(7) || "https://mycontainergmbh.com";
const details = process.argv.includes("--details");
const googleNamespace = "http://base.google.com/ns/1.0";
const googleFields = new Set(["id", "title", "description", "link", "price", "availability", "canonical_link"]);

function inspectXml(xml) {
  const parser = new SaxesParser({ xmlns: true });
  const path = [];
  const offers = new Map();
  const errors = [];
  let channelCount = 0;
  let itemCount = 0;
  let item = null;
  let field = "";
  let language = "";
  const append = (value) => {
    if (field === "language") language += value;
    else if (field) item[field] += value;
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("opentag", ({ uri, local }) => {
    path.push(uri ? "@" + local : local);
    const location = path.join("/");
    if (location === "rss/channel") channelCount++;
    if (location === "rss/channel/language") field = "language";
    if (location === "rss/channel/item") {
      itemCount++;
      item = {};
    }
    if (item && path.length === 4 && ((!uri && local === "link") || (uri === googleNamespace && googleFields.has(local)))) {
      if (Object.hasOwn(item, local)) errors.push("Item " + itemCount + " has duplicate " + local);
      field = local;
      item[field] = "";
    }
  });
  parser.on("closetag", () => {
    if (path.length === 4 || path.join("/") === "rss/channel/language") field = "";
    if (path.join("/") === "rss/channel/item") {
      const id = item.id?.trim();
      const label = id || "Item " + itemCount;
      if (!id || offers.has(id)) errors.push(label + " has a missing or duplicate g:id");
      if (!item.title?.trim() || !item.description?.trim()) errors.push(label + " lacks a title or description");
      if (!/^https:\/\/24kariv\.com\/de\/product\/[^/?#\s]+$/.test(item.link) || item.canonical_link !== item.link) {
        errors.push(label + " has an invalid German product or canonical link");
      }
      if (!/^\d+\.\d{2} EUR$/.test(item.price) || !(parseFloat(item.price) > 0)) errors.push(label + " has an invalid EUR price");
      if (item.availability !== "in_stock") errors.push(label + " is not in stock");
      if (id) offers.set(id, item);
      item = null;
    }
    path.pop();
  });
  parser.write(xml).close();
  if (channelCount !== 1 || language.trim() !== "de") errors.push("Expected one German RSS channel");
  if (!itemCount) errors.push("The published feed is empty");
  return { itemCount, offers, errors };
}

async function auditPublic() {
  const feed = new URL("/api/feeds/" + storeId + "/google.xml", base);
  let verified = true;
  let canonicalOffers;
  for (const [query, supported] of [
    ["?market=DE&locale=de", true], ["", true], ["?market=DE&locale=en", false],
    ["?market=CZ&locale=de", false], ["?market=CZ&locale=cs", false],
  ]) {
    const url = feed.href + query;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(75000) });
      const contentType = response.headers.get("content-type") || "";
      const xmlType = /^(?:application\/(?:rss\+)?xml|text\/xml)(?:;|$)/i.test(contentType);
      let result;
      if (supported && response.status === 200 && xmlType) {
        result = inspectXml(await response.text());
        if (query) canonicalOffers = result.offers;
      } else {
        await response.body?.cancel();
      }
      const valid = supported ? !!result && !result.errors.length : [400, 404, 410].includes(response.status) && !xmlType;
      verified &&= valid;
      console.log(JSON.stringify({ url, status: response.status, contentType, valid,
        ...(result && { items: result.itemCount, uniqueIds: result.offers.size, errorCount: result.errors.length,
          errors: details ? result.errors : result.errors.slice(0, 5) }) }));
    } catch (error) {
      verified = false;
      console.error(JSON.stringify({ url, valid: false, error: error.message }));
    }
  }
  return { verified, canonicalOffers };
}

// Optional database comparison. The normal deployment smoke check needs only the public URL.
async function auditInventory(offers) {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const [{ createClient }, { stripHtml }, { isKarivEligible }, { MERCHANT_TRANSLATION_FIELDS, selectMerchantTranslation }] = await Promise.all([
    import("@supabase/supabase-js"), import("../lib/html.ts"), import("../lib/kariv-gmc-policy.ts"), import("../lib/merchant-translations.ts"),
  ]);
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  async function allRows(factory) {
    const rows = [];
    for (;;) {
      const query = factory();
      const { data, error } = await (rows.length ? query.gt("id", rows.at(-1).id) : query).order("id").limit(500);
      if (error || !data) throw error ?? new Error("Catalog read failed");
      if (!data.length) return rows;
      rows.push(...data);
    }
  }
  const { data: store, error } = await client.from("stores").select("google_content_language").eq("id", storeId).single();
  if (error) throw error;
  const [products, translations] = await Promise.all([
    allRows(() => client.from("products").select("id,name,description,google_title,google_description,short_description,slug,images,price,currency,condition,status,attributes,stock_quantity")
      .eq("store_id", storeId).eq("status", "active").gt("stock_quantity", 0)),
    allRows(() => client.from("translations").select("id,entity_id,field_name,value")
      .eq("store_id", storeId).eq("entity_type", "product").eq("locale", "de").in("field_name", MERCHANT_TRANSLATION_FIELDS)),
  ]);
  const inStock = products.filter(isKarivEligible);
  const eur = inStock.filter((product) => (product.currency || "EUR").trim().toUpperCase() === "EUR");
  const eligible = eur.filter((product) =>
    Number.isFinite(product.price) && Number(product.price.toFixed(2)) > 0 &&
    ["new", "used", "refurbished"].includes(product.condition) && Array.isArray(product.images) &&
    product.images.some((image) => {
      const url = typeof image === "string" && URL.parse(image);
      return url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
    }));
  const byProduct = new Map();
  for (const row of translations) {
    const fields = byProduct.get(row.entity_id) ?? new Map();
    fields.set(row.field_name, stripHtml(row.value));
    byProduct.set(row.entity_id, fields);
  }
  const expected = new Map();
  const missingGerman = [];
  const normalize = (value) => value.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "").replace(/\s+/g, " ").trim();
  for (const product of eligible) {
    const source = { ...product, description: stripHtml(product.description || ""), google_description: stripHtml(product.google_description || "") };
    const copy = selectMerchantTranslation(source, store.google_content_language.trim().toLowerCase(), "de", byProduct.get(product.id) ?? new Map());
    if (copy?.name.trim() && copy.description.trim()) expected.set(product.id, { ...copy, price: product.price.toFixed(2) + " EUR" });
    else missingGerman.push(product.id);
  }
  const mismatches = [];
  for (const [id, item] of offers ?? []) {
    const copy = expected.get(id);
    if (!copy || copy.price !== item.price || normalize(copy.name) !== normalize(item.title ?? "") ||
        normalize(copy.description) !== normalize(item.description ?? "")) mismatches.push(id);
  }
  const absent = offers ? [...expected.keys()].filter((id) => !offers.has(id)) : [];
  console.log(JSON.stringify({ activeInStock: inStock.length, nonEur: inStock.length - eur.length, eligibleForLanguageCheck: eligible.length,
    translationRows: translations.length, missingGerman: missingGerman.length, expectedOffers: expected.size,
    absentFromFeed: offers ? absent.length : null, publishedContentMismatches: offers ? mismatches.length : null,
    ...(details && { missingGermanIds: missingGerman, mismatchedIds: mismatches, absentIds: absent }) }));
  return !!offers && !mismatches.length && !absent.length;
}

try {
  const { verified, canonicalOffers } = await auditPublic();
  const inventoryValid = !process.argv.includes("--inventory") || await auditInventory(canonicalOffers);
  if (process.argv.includes("--verify") && (!verified || !inventoryValid)) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

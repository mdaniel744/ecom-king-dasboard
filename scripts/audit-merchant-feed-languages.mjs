// node scripts/audit-merchant-feed-languages.mjs [--base=https://...] [--verify] [--inventory] [--invoice-rollout] [--details]
import nextEnv from "@next/env";
import { SaxesParser } from "saxes";
import { KARIV_GLAMOUR_STORE_ID } from "../lib/tenant-ids.js";
import { isValidMerchantGtin } from "../lib/kariv-watch-identifiers.js";

const storeId = KARIV_GLAMOUR_STORE_ID;
const base = process.argv.find((arg) => arg.startsWith("--base="))?.slice(7) || "https://mycontainergmbh.com";
const details = process.argv.includes("--details");
const googleNamespace = "http://base.google.com/ns/1.0";
const googleFields = new Set(["id", "title", "description", "link", "price", "availability", "canonical_link",
  "color", "material", "gender", "age_group", "gtin", "mpn", "identifier_exists", "external_seller_id"]);

function inspectXml(xml) {
  const parser = new SaxesParser({ xmlns: true });
  const path = [];
  const offers = new Map();
  const errors = [];
  let channelCount = 0;
  let itemCount = 0;
  let item = null;
  let field = "";
  let structured = "";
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
    if (item && path.length === 4 && uri === googleNamespace && ["structured_title","structured_description"].includes(local)) {
      structured = local.slice("structured_".length);
      if (Object.hasOwn(item, structured)) errors.push("Item " + itemCount + " has duplicate " + structured);
      item[structured] = "";
      item[structured + "Source"] = "";
      item[structured + "Children"] = new Set();
    } else if (structured && path.length === 5 && uri === googleNamespace && ["content","digital_source_type"].includes(local)) {
      const children = item[structured + "Children"];
      if (children.has(local)) errors.push("Item " + itemCount + " has duplicate " + structured + " " + local);
      children.add(local);
      field = local === "content" ? structured : structured + "Source";
    } else if (item && path.length === 4 && ((!uri && local === "link") || (uri === googleNamespace && googleFields.has(local)))) {
      if (Object.hasOwn(item, local)) errors.push("Item " + itemCount + " has duplicate " + local);
      field = local;
      item[field] = "";
    }
  });
  parser.on("closetag", () => {
    if (structured && path.length === 5) field = "";
    if (structured && path.length === 4) {
      if (item[structured + "Source"].trim() !== "trained_algorithmic_media") {
        errors.push("Item " + itemCount + " has an invalid " + structured + " digital source type");
      }
      delete item[structured + "Children"];
      structured = "";
    }
    if (path.length === 4 || path.join("/") === "rss/channel/language") field = "";
    if (path.join("/") === "rss/channel/item") {
      const id = item.id?.trim();
      const label = id || "Item " + itemCount;
      if (!id || offers.has(id)) errors.push(label + " has a missing or duplicate g:id");
      if (!item.title?.trim() || !item.description?.trim()) errors.push(label + " lacks a title or description");
      if (!/^https:\/\/24kariv\.com\/product\/[^/?#\s]+$/.test(item.link) || item.canonical_link !== item.link) {
        errors.push(label + " has an invalid German product or canonical link");
      }
      if (!/^\d+\.\d{2} EUR$/.test(item.price) || !(parseFloat(item.price) > 0)) errors.push(label + " has an invalid EUR price");
      if (item.availability !== "in_stock") errors.push(label + " is not in stock");
      if (!item.color?.trim() ||
          !["male","female","unisex"].includes(item.gender) ||
          !["newborn","infant","toddler","kids","adult"].includes(item.age_group)) {
        errors.push(label + " lacks required watch attributes");
      }
      if (item.gtin !== undefined && !isValidMerchantGtin(item.gtin)) errors.push(label + " has an invalid GTIN");
      if (process.env.KARIV_GMC_ACCOUNT_MODE === "multi-seller" && !item.external_seller_id) errors.push(label + " lacks a seller ID");
      if (item.external_seller_id !== undefined && !/^[A-Za-z0-9.~_-]{1,50}$/.test(item.external_seller_id)) errors.push(label + " has an invalid seller ID");
      if (id) offers.set(id, item);
      item = null;
    }
    path.pop();
  });
  parser.write(xml).close();
  const germanChannel = channelCount === 1 && language.trim() === "de";
  if (!germanChannel) errors.push("Expected one German RSS channel");
  if (!itemCount && !process.argv.includes("--inventory")) errors.push("The published feed is empty; verify against inventory");
  return { itemCount, offers, errors, germanChannel };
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

async function inventoryTools() {
  const [{ createClient }, { createJiti }] = await Promise.all([import("@supabase/supabase-js"), import("jiti")]);
  const loader = createJiti(import.meta.url);
  const { loadKarivFeedInventory, KARIV_INVOICE_DEALERS_RPC } = await loader.import("../lib/kariv-feed-inventory.ts");
  const { karivProductUrl } = await loader.import("../lib/kariv-product-url.ts");
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return { client, loadKarivFeedInventory, karivProductUrl, KARIV_INVOICE_DEALERS_RPC };
}

// Read-only comparison of published IDs against current eligibility. Never part of the dashboard build.
async function checkProductionRollout() {
  nextEnv.loadEnvConfig(process.cwd(), false);
  const project = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (process.env.LOCAL_DEMO_MODE === "true" || !URL.canParse(project) ||
      new URL(project).origin !== "https://wizrktgdocaemfkzlkxp.supabase.co") {
    throw new Error("Invoice checkout rollout check requires the production Kariv project with LOCAL_DEMO_MODE disabled.");
  }

  const { client, loadKarivFeedInventory, KARIV_INVOICE_DEALERS_RPC } = await inventoryTools();
  const probe = await client.rpc(KARIV_INVOICE_DEALERS_RPC, { p_store_id: storeId }).select("dealer_user_id,policy_revision").limit(1);
  if (probe.error || !Array.isArray(probe.data)) {
    throw new Error("Cannot verify invoice checkout. Check the connection and install the Kariv invoice checkout migration if it is missing.");
  }
  const { products, offers } = await loadKarivFeedInventory(client, storeId);
  console.log(JSON.stringify({ event: "kariv_gmc_rollout_check", active: products.length, projectedOffers: offers.size }));
  const feed = new URL("/api/feeds/" + storeId + "/google.xml?market=DE&locale=de", base);
  const response = await fetch(feed, { redirect: "error", signal: AbortSignal.timeout(75000) });
  if (!response.ok || !/^(?:application\/(?:rss\+)?xml|text\/xml)(?:;|$)/i.test(response.headers.get("content-type") || "")) {
    throw new Error("The current German XML feed could not be verified.");
  }
  const live = inspectXml(await response.text());
  if (!live.germanChannel || live.itemCount !== live.offers.size) throw new Error("Expected a German RSS channel with distinct offer IDs.");
  const removed = [...live.offers.keys()].filter(id => !offers.has(id));
  if (removed.length) throw new Error(`Invoice checkout would remove ${removed.length} of ${live.itemCount} live offers. The published feed has not been changed.`);
}

async function auditInventory(offers) {
  nextEnv.loadEnvConfig(process.cwd(), false);
  const { client, loadKarivFeedInventory, karivProductUrl } = await inventoryTools();
  const { products, offers: expected, skipped } = await loadKarivFeedInventory(client, storeId);
  const normalize = (value) => value.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "").replace(/\s+/g, " ").trim();
  const mismatches = [];
  for (const [id, item] of offers ?? []) {
    const offer = expected.get(id);
    if (!offer) { mismatches.push(id); continue; }
    const { product, text } = offer;
    if (product.price.toFixed(2) + " EUR" !== item.price || item.link !== karivProductUrl(product, text.slug) ||
        normalize(text.name) !== normalize(item.title ?? "") || normalize(text.description) !== normalize(item.description ?? "") ||
        text.generatedTitle !== Boolean(item.titleSource) || text.generatedDescription !== Boolean(item.descriptionSource) ||
        (item.external_seller_id ?? null) !== offer.externalSellerId || (item.gtin ?? null) !== offer.identifiers.gtin ||
        (item.mpn ?? null) !== offer.identifiers.mpn || (item.identifier_exists ?? null) !== offer.identifiers.identifierExists ||
        (item.material ?? "") !== offer.apparel.material.trim() ||
        (item.gender ?? "") !== offer.apparel.gender || (item.age_group ?? "") !== offer.apparel.age_group ||
        (item.color ?? "") !== offer.apparel.color.split("/").map(value => value.trim()).join("/")) mismatches.push(id);
  }
  const absent = offers ? [...expected.keys()].filter((id) => !offers.has(id)) : [];
  console.log(JSON.stringify({ scannedActive: products.length, exclusions: skipped, expectedOffers: expected.size,
    absentFromFeed: offers ? absent.length : null, publishedContentMismatches: offers ? mismatches.length : null,
    ...(details && { mismatchedIds: mismatches, absentIds: absent }) }));
  return !!offers && !mismatches.length && !absent.length;
}

try {
  if (process.argv.some(arg => ["--invoice-rollout", "--escrow-rollout", "--prebuild"].includes(arg))) {
    await checkProductionRollout();
  } else {
    const { verified, canonicalOffers } = await auditPublic();
    const inventoryValid = !process.argv.includes("--inventory") || await auditInventory(canonicalOffers);
    if (process.argv.includes("--verify") && (!verified || !inventoryValid)) process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

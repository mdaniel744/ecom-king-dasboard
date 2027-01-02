import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { SaxesParser } from "saxes";
import * as locales from "../lib/merchant-locales.ts";
import * as translations from "../lib/merchant-translations.ts";
import * as apparel from "../lib/merchant-apparel.ts";
import * as apexOptions from "../lib/apex-options.ts";
import * as identifiers from "../lib/product-identifiers.ts";
import * as html from "../lib/html.ts";
import * as policy from "../lib/kariv-gmc-policy.ts";
import * as guard from "../lib/kariv-gmc-guard.ts";
import { KARIV_GLAMOUR_STORE_ID } from "../lib/tenant-ids.js";

import * as dealers from "../lib/kariv-marketplace-dealers.js";
import * as offers from "../lib/kariv-merchant-offers.ts";
import { editorOriginRows } from "../lib/kariv-merchant-text-origin.ts";
import * as inventory from "../lib/kariv-public-inventory.ts";
import * as feedInventory from "../lib/kariv-feed-inventory.ts";
import * as xmlCopy from "../lib/kariv-xml-copy.ts";
import * as metaOverrides from "../lib/kariv-meta-overrides.ts";
import { karivFeedAccount } from "../lib/kariv-feed-account.ts";
import * as transactions from "../lib/kariv-transactional-listings.ts";
import * as links from "../lib/kariv-product-url.ts";

const require = createRequire(import.meta.url);
// The default fixture models a confirmed single-seller account.
process.env.KARIV_GMC_ACCOUNT_MODE = "single-seller";
process.env.KARIV_GMC_SINGLE_SELLER_ID = "dealer";
const otherId = "00000000-0000-4000-8000-000000000209";

function loadModule(path, imports) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  compileFunction(compiled, ["require", "module", "exports"])(
    (key) => Object.hasOwn(imports, key) ? imports[key] : require(key), module, module.exports
  );
  return module.exports;
}

// Run the XML handler and its real translation/link helpers against the
// project's in-memory Supabase client. No currency, Merchant or database calls.
async function fixture(id = KARIV_GLAMOUR_STORE_ID, markets = ["CZ", "DE"], domain = "watches.example", options = {}) {
  const db = loadModule("../lib/local-demo.ts", { "server-only": {} }).createLocalDemoClient();
  await db.from("stores").insert({
    id, domain, owner_user_id: "kariv-owner", name: "Watches", google_content_language: "en",
    enabled_locales: ["de", "cs"], google_push_locales: ["en", "cs"], google_feed_label: markets[0],
    google_feed_labels: markets, product_url_path: "product", product_url_path_overrides: {},
    source_locale_has_prefix: true,
  });
  await db.from("dealer_applications").insert({
    id: "dealer-approval", store_id: id, dealer_user_id: "dealer", company_name: "Uhrenhaus Müller",
    status: "approved", created_at: "2026-05-01T12:00:00Z",
  });
  await db.from("brands").insert({ id: "primary-brand", store_id: id, name: "Brand" });
  await db.from("products").insert({
    id: "watch", store_id: id, status: "active", stock_quantity: 1, price: 90, currency: "EUR", condition: "used",
    images: ["https://watches.example/watch.jpg"], name: "English watch", description: "English description.",
    slug: "watch", brand: "Brand", brand_id: "primary-brand", reference_number: "DA-100", dealer_user_id: "dealer", category_id: "category",
    attributes: { "Dial Color": "Blau", Gender: "Unisex", "Age group": "Adult" },
  });
  await db.from("categories").insert({ id: "category", store_id: id, name: "Watches" });
  for (const [locale, fields, category] of [
    ["de", { name: "Deutsche Uhr", description: "Deutsche Beschreibung der Uhr mit blauem Zifferblatt und originalem Armband.", slug: "deutsche-uhr" }, "Armbanduhren"],
    ["cs", { name: "České hodinky", description: "Český popis.", slug: "ceske-hodinky" }, "Hodinky"],
  ]) {
    for (const [field_name, value] of Object.entries(fields)) {
      await db.from("translations").insert({ store_id: id, entity_type: "product", entity_id: "watch", locale, field_name, value });
    }
    await db.from("translations").insert({ store_id: id, entity_type: "category", entity_id: "category", locale, field_name: "name", value: category });
  }
  const reads = [];
  const imports = {
    "@/lib/tenant-ids": { KARIV_GLAMOUR_STORE_ID },
    "@/lib/apex-options": apexOptions,
    "server-only": {}, "google-auth-library": {}, "@/lib/merchant-rules": {},
    "@/lib/merchant-api-client": {}, "@/lib/kariv-product-url": links, "@/lib/kariv-marketplace-dealers": dealers, "@/lib/kariv-merchant-offers": offers, "@/lib/kariv-public-inventory": inventory, "@/lib/kariv-gmc-policy": policy,
    "@/lib/kariv-gmc-guard": { karivGmcQuotaThreshold: () => guard.karivGmcQuotaThreshold(options.threshold) },
    "@/lib/kariv-feed-inventory": feedInventory,
    "@/lib/kariv-xml-copy": xmlCopy,
    "@/lib/kariv-meta-overrides": metaOverrides,
    "@/lib/supabase-admin": { supabaseAdmin: { rpc(fn, args) {
      assert.equal(fn, "kariv_invoice_checkout_ready_dealers");
      assert.equal(args.p_store_id, KARIV_GLAMOUR_STORE_ID);
      reads.push(fn);
      let after;
      return { select(columns) { assert.equal(columns, "dealer_user_id,policy_revision"); return this; },
        gt(_, cursor) { after = cursor; return this; }, order() { return this; },
        async limit() { return options.fail === fn ? { error: new Error("Unavailable") } : {
          data: (options.readyDealers ?? ["dealer"]).filter(id => !after || id > after).sort()
            .slice(0, options.cap || 500).map(dealer_user_id => ({dealer_user_id,policy_revision: options.revision ?? 1})),
        }; } };
    }, from(table) {
      reads.push(table);
      const query = db.from(table);
      if (options.fail === table) query.then = (resolve) => Promise.resolve({ data: null, error: { message: "Read failed" } }).then(resolve);
      if (options.cap) {
        const limit = query.limit.bind(query);
        query.limit = (n) => limit(Math.min(n, options.cap));
      }
      return query;
    } } },
    "@/lib/merchant-locales": locales, "@/lib/merchant-apparel": apparel, "@/lib/merchant-translations": translations,
    "@/lib/product-identifiers": identifiers, "@/lib/html": html,
    "@/lib/market-pricing": { createMarketPriceConverter: async (market) => {
      assert.notEqual(id, KARIV_GLAMOUR_STORE_ID, "German Kariv storefront displays the recorded price including any tax");
      return { convert: (amount) => ({ amount, currency: market === "DE" ? "EUR" : "CZK" }) };
    } },
  };
  imports["@/lib/google-merchant"] = loadModule("../lib/google-merchant.ts", imports);
  const { GET } = loadModule("../app/api/feeds/[storeId]/google.xml/route.ts", imports);
  function request(query = "", storeId = id) {
    return GET(new Request(`https://dashboard.example/api/feeds/${storeId}/google.xml${query}`), { params: Promise.resolve({ storeId }) });
  }
  let metaHandler;
  function meta(query = "", storeId = id) {
    metaHandler ??= loadModule("../app/api/feeds/[storeId]/meta.xml/route.ts", imports).GET;
    const url = "https://dashboard.example/api/feeds/" + storeId + "/meta.xml" + query;
    return metaHandler(new Request(url), { params: Promise.resolve({ storeId }) });
  }
  async function prices(query = "") {
    const marketPricing = loadModule("../lib/market-pricing.ts", {
      ...imports, "@/lib/tenant-ids": { KARIV_GLAMOUR_STORE_ID }, "@/lib/cnb-rates": {},
    });
    const { GET } = loadModule("../app/api/storefront/prices/[storeId]/route.ts", {
      ...imports, "@/lib/kariv-transactional-listings": transactions, "next/server": { NextResponse: Response },
      "@/lib/rate-limit": { checkRateLimit: () => true },
      "@/lib/market-pricing": {
        ...marketPricing,
        createMarketPriceConverter(market, store, currencies) {
          if (id === KARIV_GLAMOUR_STORE_ID) assert.deepEqual([...new Set(currencies)], ["EUR"]);
          return marketPricing.createMarketPriceConverter(market, store, currencies);
        },
      },
    });
    const req = new Request("https://dashboard.example/api/storefront/prices/" + id + query);
    req.nextUrl = new URL(req.url);
    return GET(req, { params: Promise.resolve({ storeId: id }) });
  }
  return { db, request, meta, reads, prices, client: imports["@/lib/supabase-admin"].supabaseAdmin };
}

test("Meta uses plain product fields while Google retains structured text and dealer IDs", async t => {
  const mode = process.env.KARIV_GMC_ACCOUNT_MODE;
  t.after(() => { process.env.KARIV_GMC_ACCOUNT_MODE = mode; });
  process.env.KARIV_GMC_ACCOUNT_MODE = "standard";
  const readyDealers = ["dealer"];
  const { db, request, meta } = await fixture(KARIV_GLAMOUR_STORE_ID, ["DE"], "24kariv.com", { readyDealers });
  await db.from("translations").update({ translator: "ai" }).eq("entity_id", "watch").eq("locale", "de");
  await db.from("translations").update({ value: "Deutsche Uhr & Armband" }).eq("entity_id", "watch")
    .eq("locale", "de").eq("field_name", "name");
  await db.from("products").update({ sale_price: 75 }).eq("id", "watch");
  for (const query of ["", "?market=DE&locale=de"]) {
    const response = await meta(query);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Content-Type"), /application\/xml/);
    const xml = await response.text();
    const parsed = {};
    const parser = new SaxesParser({ xmlns: true });
    let field;
    parser.on("opentag", tag => { field = tag.uri === "http://base.google.com/ns/1.0" ? tag.local : null; });
    parser.on("closetag", () => { field = null; });
    const append = value => { if (field) parsed[field] = (parsed[field] ?? "") + value; };
    parser.on("text", append);
    parser.on("cdata", append);
    parser.write(xml).close();
    assert.equal(xml.match(/<item>/g)?.length, 1);
    assert.doesNotMatch(xml, /structured_|trained_algorithmic_media|external_seller_id|dealer_user_id|dealer-approval|English watch/);
    const fields = {
      id: "watch", title: "Deutsche Uhr & Armband", description: "Deutsche Beschreibung der Uhr mit blauem Zifferblatt und originalem Armband. " + metaOverrides.metaDelivery.de,
      link: "https://24kariv.com/product/deutsche-uhr", image_link: "https://watches.example/watch.jpg",
      availability: "in stock", condition: "used", price: "90.00 EUR", sale_price: "75.00 EUR", brand: "Brand",
    };
    for (const [key, value] of Object.entries(fields)) assert.equal(parsed[key], value, key);
  }
  for (const [query, title, dial, shipping] of [
    ["?locale=cs", "Hodinky Brand DA-100", "Ciferník", "Pojištěná doprava zdarma do Česka"],
    ["?market=DE&locale=cs", "Hodinky Brand DA-100", "Ciferník", "Pojištěná doprava zdarma do Česka"],
    ["?market=DE&locale=en", "Brand DA-100 watch", "Dial", "Free insured delivery to Germany"],
    ["?market=DE&locale=fr", "Montre Brand DA-100", "Cadran", "Livraison assurée gratuite en France métropolitaine"],
    ["?market=DE&locale=es", "Reloj Brand DA-100", "Esfera", "Envío asegurado gratuito a España"],
  ]) {
    const locale = new URLSearchParams(query).get("locale");
    const response = await meta(query);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Language"), locale);
    const xml = await response.text();
    assert.ok(xml.includes(title) && xml.includes(dial), locale);
    assert.ok(xml.includes(shipping), locale);
    assert.ok(xml.includes(metaOverrides.metaDelivery[locale]), locale);
    assert.ok(xml.includes(`https://24kariv.com/${locale}/product/deutsche-uhr`));
    assert.ok(xml.includes("75.00 EUR") && xml.includes("<g:id>watch</g:id>"));
    assert.doesNotMatch(xml, /Deutsche Beschreibung|English description|ceske-hodinky|CZK|g:structured_/);
  }
  const google = await (await request()).text();
  assert.match(google, /<g:structured_title>/);
  assert.match(google, /<g:structured_description>/);
  assert.match(google, /<g:external_seller_id>kariv-/);
  readyDealers.length = 0;
  assert.doesNotMatch(await (await meta()).text(), /<item>/);
  readyDealers.push("dealer");
  await db.from("products").update({ stock_quantity: 0 }).eq("id", "watch");
  assert.doesNotMatch(await (await meta()).text(), /<item>/);
});

test("Meta rejects other stores, unsupported markets and ambiguous parameters, and fails closed on outages", async () => {
  const { meta, reads } = await fixture();
  assert.equal((await meta("", otherId)).status, 404);
  assert.equal(reads.length, 0);
  for (const query of ["?market=CZ", "?locale=it", "?locale=constructor", "?locale=de&locale=de", "?market=DE&market=DE"]) {
    assert.equal((await meta(query)).status, 400, query);
  }
  assert.ok(!reads.includes("products"));
  const unsupported = await fixture(KARIV_GLAMOUR_STORE_ID, ["CZ"]);
  assert.equal((await unsupported.meta("?locale=cs")).status, 400);
  for (const fail of ["products", "kariv_invoice_checkout_ready_dealers"]) {
    const broken = await fixture(KARIV_GLAMOUR_STORE_ID, ["DE"], "24kariv.com", { fail });
    const response = await broken.meta();
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /<rss|Read failed|Unavailable/);
  }
});

test("bare and explicit German feeds emit one stable German offer with its storefront slug even without a saved domain", async () => {
  const { db, request } = await fixture(KARIV_GLAMOUR_STORE_ID, ["CZ", "DE"], null);
  for (const query of ["", "?market=DE", "?locale=de", "?market=DE&locale=de"]) {
    const response = await request(query, KARIV_GLAMOUR_STORE_ID.toUpperCase());
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Language"), "de");
    assert.match(response.headers.get("Content-Type"), /application\/xml/);
    const xml = await response.text();
    assert.equal(xml.match(/<item>/g)?.length, 1);
    assert.match(xml, /<g:id>watch<\/g:id>/);
    assert.match(xml, /Deutsche Beschreibung/);
    assert.match(xml, /Armbanduhren/);
    assert.match(xml, /<g:price>90\.00 EUR<\/g:price>/);
    assert.ok(xml.includes("<g:link>https://24kariv.com/product/deutsche-uhr</g:link>"));
    assert.doesNotMatch(xml, /English watch|de\/product\/deutsche-uhr/);
  }
  await db.from("products").update({ sku: "new-sku", slug: "new-slug", sale_price: 70 }).eq("id", "watch");
  const xml = await (await request()).text();
  assert.ok(xml.includes("<g:id>watch</g:id>") && xml.includes("/product/deutsche-uhr") && xml.includes("70.00 EUR"));
});

test("Kariv labels only the emitted German AI Merchant override, independently per field", async () => {
  for (const [id, source] of [[KARIV_GLAMOUR_STORE_ID, "de"], [KARIV_GLAMOUR_STORE_ID, "en"], [otherId, "de"]]) {
    const { db, request } = await fixture(id);
    await db.from("stores").update({ google_content_language: source }).eq("id", id);
    await db.from("products").update({ source_locale: source, google_title: "Meine Uhr", google_description: "Diese Uhr hat ein blaues Zifferblatt." }).eq("id","watch");
    const target = (field) => db.from("translations").update({ translator: "ai" }).eq("entity_id","watch")
      .eq("field_name",field).eq("locale","de");
    for (const [name, value, author] of [["google_title","Meine Uhr","human"], ["google_description","Diese Uhr hat ein blaues Zifferblatt.","ai"]]) {
      await db.from("translations").insert({ store_id:id, entity_type:"product", entity_id:"watch", locale:"de", field_name:name, value, translator:author });
    }
    const getXml = async () => (await request("?market=DE&locale=de")).text();
    let xml = await getXml();
    assert.match(xml, /<g:title><!\[CDATA\[Meine Uhr\]\]><\/g:title>/);
    if (id === otherId) {
      assert.doesNotMatch(xml, /g:structured_/);
      continue;
    }
    assert.match(xml, /<g:structured_description><g:digital_source_type>trained_algorithmic_media<\/g:digital_source_type><g:content><!\[CDATA\[Diese Uhr hat ein blaues Zifferblatt\.\]\]><\/g:content><\/g:structured_description>/);
    assert.doesNotMatch(xml, /<g:description>|<g:structured_title>/);
    await target("google_title");
    xml = await getXml();
    assert.match(xml, /<g:structured_title>/);
    assert.doesNotMatch(xml, /<g:title>/);
    if (source === "de") {
      await db.from("products").update({ google_title:"Geänderte Händlerüberschrift", google_description:null }).eq("id","watch");
      xml = await getXml();
      assert.doesNotMatch(xml, /<g:structured_/);
      assert.match(xml, /Geänderte Händlerüberschrift/);
    }
  }
});

test("five Kariv XML languages share the storefront slug, dealer, price and stock, while API locales stay German", async t => {
  const mode = process.env.KARIV_GMC_ACCOUNT_MODE;
  t.after(() => { process.env.KARIV_GMC_ACCOUNT_MODE = mode; });
  const { db, request } = await fixture();
  assert.deepEqual(locales.getMerchantFeedLocales({id: KARIV_GLAMOUR_STORE_ID}, ["en", "cs", "fr", "es"]), ["de"]);
  await db.from("products").update({ sale_price: 75, google_product_category: "Armbanduhren" }).eq("id", "watch");
  process.env.KARIV_GMC_ACCOUNT_MODE = "multi-seller";
  const byLocale = {de:"Blau", en:"Blue", cs:"Modrá", fr:"Bleu", es:"Azul"};
  const sellers = new Set();
  for (const [locale, color] of Object.entries(byLocale)) {
    const response = await request("?market=DE&locale=" + locale);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Language"), locale);
    const xml = await response.text();
    new SaxesParser({ xmlns: true }).write(xml).close();
    const prefix = "https://24kariv.com" + (locale === "de" ? "" : "/" + locale);
    const url = prefix + "/product/deutsche-uhr";
    assert.ok(xml.includes("<language>" + locale + "</language>"));
    assert.equal(xml.match(/<item>/g)?.length, 1);
    assert.ok(xml.includes("<g:id>watch</g:id>"));
    assert.ok(xml.includes("<g:link>" + url + "</g:link>"));
    assert.ok(xml.includes("<g:canonical_link>" + url + "</g:canonical_link>"));
    assert.ok(xml.includes("<g:color>" + color + "</g:color>"), locale);
    assert.ok(xml.includes("<g:price>90.00 EUR</g:price>") && xml.includes("<g:sale_price>75.00 EUR</g:sale_price>"));
    const seller = xml.match(/<g:external_seller_id>([^<]+)</)?.[1];
    assert.ok(seller?.startsWith("kariv-"));
    sellers.add(seller);
    if (locale !== "de") {
      assert.doesNotMatch(xml, /Deutsche Beschreibung|Armbanduhren|English description|ceske-hodinky/);
      assert.match(xml, /Brand DA-100/);
    }
  }
  assert.equal(sellers.size, 1);
  process.env.KARIV_GMC_ACCOUNT_MODE = "standard";
  for (const locale of Object.keys(byLocale)) {
    const xml = await (await request("?locale=" + locale)).text();
    assert.ok(xml.includes("<language>" + locale + "</language>"));
    assert.equal(xml.match(/<item>/g)?.length, 1);
    assert.ok(xml.includes("<g:id>watch</g:id>"));
    assert.ok(sellers.has(xml.match(/<g:external_seller_id>([^<]+)</)?.[1]));
  }
  process.env.KARIV_GMC_ACCOUNT_MODE = "multi-seller";
  await db.from("products").update({ stock_quantity: 0 }).eq("id", "watch");
  assert.doesNotMatch(await (await request("?locale=es")).text(), /<item>/);
});

test("unsupported markets, languages and ambiguous parameters cannot generate Kariv XML", async () => {
  const { request, reads } = await fixture();
  for (const query of ["?locale=it", "?locale=cz", "?market=AT", "?locale=cs&market=CZ", "?locale=de&locale=en", "?market=DE&market=CZ"]) {
    assert.equal((await request(query)).status, 400, query);
  }
  assert.ok(!reads.includes("products"));
  assert.equal((await (await fixture(KARIV_GLAMOUR_STORE_ID, ["CZ"])).request()).status, 400);
});

test("a persisted German editor digest survives reopening and follows only matching feed content", async () => {
  const { db, request } = await fixture();
  const copy = { description: "<p>Deutsche Beschreibung der Uhr mit blauem Zifferblatt und originalem Armband.</p>" };
  const form = new FormData();
  form.set("merchant_ai_description", copy.description);
  for (const row of editorOriginRows(form, copy, copy, "de", "de")) {
    await db.from("translations").insert({ store_id: KARIV_GLAMOUR_STORE_ID, entity_type: "product", entity_id: "watch",
      field_name: row.fieldName, locale: row.locale, translator: row.translator, value: row.value });
  }
  const first = await (await request()).text();
  assert.match(first, /<g:structured_description>/);
  assert.doesNotMatch(first, /<g:structured_title>/);
  assert.match(await (await request()).text(), /<g:structured_description>/);
  await db.from("translations").update({ value: "Diese Uhr hat ein braunes Zifferblatt und ein Lederarmband.", translator: "human" })
    .eq("entity_id", "watch").eq("field_name", "description").eq("locale", "de");
  const edited = await (await request()).text();
  assert.match(edited, /ein braunes Zifferblatt/);
  assert.doesNotMatch(edited, /<g:structured_description>/);
});

test("watch facts, verified payment and the selected text control Merchant attributes", async () => {
  const {db, request} = await fixture();
  await db.from("translations").update({ translator: "ai" }).eq("entity_id","watch").eq("locale","de");
  await db.from("products").update({ gtin:"1234567890123" }).eq("id","watch");
  let xml = await (await request()).text();
  for (const attribute of ["structured_title", "structured_description"]) assert.ok(xml.includes("<g:" + attribute + ">"));
  assert.match(xml, /<g:color>Blau<\/g:color>/);
  assert.match(xml, /<g:age_group>adult<\/g:age_group>/);
  assert.doesNotMatch(xml, /<g:gtin>|<g:external_seller_id>/);
  assert.match(xml, /<g:mpn>DA-100<\/g:mpn>/);
  await db.from("products").update({ attributes: { "Dial Color":"Blau", Gender:"Unbekannt" } }).eq("id","watch");
  xml = await (await request()).text();
  assert.doesNotMatch(xml, /<item>/);
  const blocked = await fixture(KARIV_GLAMOUR_STORE_ID, ["DE"], null, {readyDealers:[]});
  const response = await blocked.request();
  assert.equal(response.status,200);
  assert.doesNotMatch(await response.text(), /<item>/);
});

test("configured account mode separates seller identity from offer identity and scopes single-seller feeds", async (t) => {
  const previousMode = process.env.KARIV_GMC_ACCOUNT_MODE;
  const previousId = process.env.KARIV_GMC_SINGLE_SELLER_ID;
  t.after(() => {
    if (previousMode === undefined) delete process.env.KARIV_GMC_ACCOUNT_MODE; else process.env.KARIV_GMC_ACCOUNT_MODE = previousMode;
    if (previousId === undefined) delete process.env.KARIV_GMC_SINGLE_SELLER_ID; else process.env.KARIV_GMC_SINGLE_SELLER_ID = previousId;
  });
  const historicalId = "historical:DEALER_" + "x".repeat(72);
  const {db, request, client} = await fixture(KARIV_GLAMOUR_STORE_ID, ["DE"], null, {readyDealers:["dealer",historicalId], cap:1});
  await db.from("dealer_applications").insert({id:"second-app",store_id:KARIV_GLAMOUR_STORE_ID,dealer_user_id:historicalId,
    company_name:"Uhrenhaus",status:"approved",created_at:"2026-06-01"});
  const {data:watch} = await db.from("products").select().eq("id","watch").single();
  await db.from("products").insert({...watch,id:"second",slug:"zweite",source_locale:"de",name:"Zweite Uhr",
    description:"Diese Uhr hat ein blaues Zifferblatt und ein originales Armband.",dealer_user_id:historicalId});
  const xml = async () => (await request()).text();
  delete process.env.KARIV_GMC_ACCOUNT_MODE;
  process.env.KARIV_GMC_SINGLE_SELLER_ID = historicalId;
  assert.deepEqual(karivFeedAccount(), {mode:"standard",dealerId:null});
  const standard = await xml();
  assert.equal(standard.match(/<item>/g)?.length, 2);
  assert.equal(standard.match(/<g:external_seller_id>kariv-[A-Za-z0-9_-]{43}</g)?.length, 2);
  assert.ok(!standard.includes(historicalId));
  const api = await feedInventory.loadKarivFeedInventory(client, KARIV_GLAMOUR_STORE_ID);
  assert.equal(api.account.mode, "standard");
  assert.equal(api.offers.size, 0);
  process.env.KARIV_GMC_ACCOUNT_MODE = "unconfirmed";
  assert.equal(karivFeedAccount().mode, "standard");
  assert.equal(await xml(), standard);
  process.env.KARIV_GMC_ACCOUNT_MODE = "standard";
  assert.equal(await xml(), standard);
  process.env.KARIV_GMC_ACCOUNT_MODE = "multi-seller";
  const ids = str => [...str.matchAll(/<g:external_seller_id>([^<]+)</g)].map(m=>m[1]);
  const first = await xml();
  assert.equal(first, standard);
  const sellers = ids(first);
  assert.equal(new Set(sellers).size,2);
  assert.ok(sellers.every(v => /^[A-Za-z0-9.~_-]{1,50}$/.test(v)));
  assert.ok(first.includes("<g:id>watch</g:id>") && !first.includes(historicalId));
  await db.from("dealer_applications").update({company_name:"Updated dealer"}).eq("id","second-app");
  assert.deepEqual(ids(await xml()),sellers);
  process.env.KARIV_GMC_ACCOUNT_MODE = "single-seller";
  process.env.KARIV_GMC_SINGLE_SELLER_ID = historicalId;
  const single = await xml();
  assert.match(single, /<g:id>second<\/g:id>/);
  assert.doesNotMatch(single, /<g:id>watch<\/g:id>|external_seller_id/);
  delete process.env.KARIV_GMC_SINGLE_SELLER_ID;
  assert.equal((await request()).status,503);
});

test("invalid SQL UUID spellings are rejected before a catalog read", async () => {
  for (const id of [KARIV_GLAMOUR_STORE_ID.replaceAll("-", ""), `{${KARIV_GLAMOUR_STORE_ID}}`]) {
    const { request, reads } = await fixture(id, ["DE"], null);
    assert.equal((await request("?market=DE&locale=de")).status, 400);
    assert.deepEqual(reads, []);
  }
});

test("only German, active, available, priced and imaged watches survive a capped product read", async () => {
  const { db, request } = await fixture(KARIV_GLAMOUR_STORE_ID, ["DE"], null, { cap: 1 });
  const { data: product } = await db.from("products").select().eq("id", "watch").single();
  const { data: rows } = await db.from("translations").select().eq("entity_id", "watch").eq("locale", "de");
  const cases = {
    second: { images: ["invalid", "https://watches.example/main.jpg?a=1&b=2"], sale_price: 150,
      brand_id: "brand", attributes: { ...product.attributes, Gender: "Herren", "Case Material": "Stahl" } },
    sold: { status: "sold" }, reserved: { attributes: { Availability: "Reserved" } },
    draft: { status: "draft" }, archived: { status: "archived" }, zero: { stock_quantity: 0 },
    free: { price: 0 }, broken: { images: ["data:broken"] }, foreign: { currency: "CZK" }, untranslated: {},
  };
  await db.from("brands").insert({ id: "brand", store_id: KARIV_GLAMOUR_STORE_ID, name: "Rolex" });
  for (const [id, changes] of Object.entries(cases)) {
    await db.from("products").insert({ ...product, id, ...changes });
    if (id !== "untranslated") await db.from("translations").insert(rows.map((row) => ({
      store_id: row.store_id, locale: row.locale, entity_type: "product", field_name: row.field_name,
      entity_id: id, value: row.field_name === "slug" ? id : row.field_name === "name" ? "Uhr mit ]]\u0003> Zeichen" : row.value,
    })));
  }
  const response = await request();
  assert.equal(response.status, 200);
  const xml = await response.text();
  new SaxesParser({ xmlns: true }).write(xml).close();
  assert.deepEqual([...xml.matchAll(/<g:id>(.*?)<\/g:id>/g)].map((match) => match[1]).sort(), ["second", "watch"]);
  assert.ok(xml.includes("main.jpg?a=1&amp;b=2"));
  assert.ok(xml.includes("]]]]><![CDATA[>") && !xml.includes("\u0003"));
  assert.doesNotMatch(xml, /<g:sale_price>/);
  assert.ok(xml.includes("<g:brand>Rolex</g:brand>") && xml.includes("<g:material>Stahl</g:material>"));
  assert.match(xml, /<g:gender>male<\/g:gender>/);
  await db.from("products").update({ stock_quantity: 0 }).eq("id", "watch");
  const afterSale = await (await request()).text();
  assert.doesNotMatch(afterSale, /<g:id>watch<\/g:id>/);
});

test("verified marketplace dealer publication controls the German XML throughout its lifecycle", async () => {
  const { db, request } = await fixture();
  const { data: original } = await db.from("products").select().eq("id", "watch").single();
  for (const [id, seller] of [
    ["unassigned", {}], ["house", { dealer_id: "kariv-owner" }],
    ["conflict", { dealer_id: "dealer", dealer_user_id: "another" }],
    ["foreign", { dealer_id: "other-merchant" }], ["rejected", { dealer_id: "revoked" }],
    ["approved-legacy", { dealer_id: "dealer" }],
  ]) {
    await db.from("products").insert({
      ...original, id, slug: id, dealer_user_id: null, source_language: "de",
      name: "Deutsche Uhr", description: "Diese Uhr hat ein blaues Zifferblatt und ein originales Armband.", ...seller,
    });
  }
  for (const [id, dealer_user_id, status, store_id, created_at] of [
    ["foreign-app", "other-merchant", "approved", otherId, "2026-01-01"],
    ["owner-app", "kariv-owner", "approved", KARIV_GLAMOUR_STORE_ID, "2026-01-01"],
    ["old-app", "revoked", "approved", KARIV_GLAMOUR_STORE_ID, "2026-01-01T12:00:00.000001Z"],
    ["new-app", "revoked", "rejected", KARIV_GLAMOUR_STORE_ID, "2026-01-01T12:00:00.000002Z"],
  ]) {
    await db.from("dealer_applications").insert({ id, store_id, dealer_user_id, status, created_at, company_name: "Uhrenhaus" });
  }
  const ids = async () => {
    const response = await request();
    assert.equal(response.status, 200);
    return [...(await response.text()).matchAll(/<g:id>([^<]+)<\/g:id>/g)].map(m => m[1]).sort();
  };
  assert.deepEqual(await ids(), ["approved-legacy", "watch"]);
  await db.from("products").update({ status: "draft" }).eq("id", "approved-legacy");
  assert.deepEqual(await ids(), ["watch"]);
  await db.from("products").update({ status: "active" }).eq("id", "approved-legacy");
  assert.deepEqual(await ids(), ["approved-legacy", "watch"]);
  await db.from("dealer_applications").update({ status: "rejected" }).eq("id", "dealer-approval");
  assert.deepEqual(await ids(), []);
});

test("the configured store language and Merchant overrides cannot publish an incomplete landing page", async () => {
  const { db, request } = await fixture();
  await db.from("stores").update({ google_content_language: "de" }).eq("id", KARIV_GLAMOUR_STORE_ID);
  const { data: original } = await db.from("products").select().eq("id", "watch").single();
  for (const [id, change] of [
    ["wrong-source", { source_locale: null }], ["conflicting-source", { source_locale: "de", language: "en" }],
    ["missing-text", { description: "<p><br></p>" }], ["repeated-title", { description: "Uhr Blau" }],
    ["english-body", { description: "This watch has a blue dial and original stainless steel bracelet." }],
    ["no-id-facts", { reference_number: null, attributes: {} }], ["placeholder", { images: ["https://images.example/no-image.jpg"] }],
    ["no-brand", { brand_id: null }], ["good", {}],
  ]) await db.from("products").insert({ ...original, id, slug: id, source_locale: "de", name: "Uhr Blau",
    description: "Die Uhr hat ein blaues Zifferblatt und ein originales Armband.",
    google_title: "Uhr mit Box", google_description: "Diese Uhr wird mit der ursprünglichen Box angeboten.", ...change });
  const response = await request();
  const xml = await response.text();
  assert.equal(response.status, 200);
  assert.deepEqual([...xml.matchAll(/<g:id>([^<]+)<\/g:id>/g)].map(m => m[1]).sort(), ["good", "watch"]);
  // Editing the UI alias wins by its saved timestamp, also for a German source store.
  await db.from("translations").insert({ store_id: KARIV_GLAMOUR_STORE_ID, entity_type:"product", entity_id:"watch",
    locale:"de", field_name:"productTitle", value:"Manuell gepflegte Uhr", updated_at:"2040-01-01T00:00:00Z" });
  assert.match(await (await request()).text(), /Manuell gepflegte Uhr/);
  await db.from("products").update({ google_title: "This watch is in excellent condition", google_description: "This watch has a blue dial." }).eq("id", "good");
  const fallback = await (await request()).text();
  assert.match(fallback, /Uhr Blau/);
  assert.doesNotMatch(fallback, /This watch/);
});

test("an ambiguous canonical is excluded even when the competing watch is out of stock", async () => {
  const { db, request } = await fixture();
  const { data: original } = await db.from("products").select().eq("id", "watch").single();
  const german = { ...original, name: "Deutsche Uhr", source_language: "de", description: "Die Uhr hat ein blaues Zifferblatt und ein Stahlarmband." };
  await db.from("products").insert({ ...german, id: "collision", stock_quantity: 0, slug: "deutsche-uhr" });
  await db.from("products").insert({ ...german, id: "available", slug: "andere-uhr" });
  const xml = await (await request()).text();
  assert.doesNotMatch(xml, /<g:id>(?:watch|collision)<\/g:id>/);
  assert.match(xml, /<g:id>available<\/g:id>/);
  await db.from("products").update({ status: "draft" }).eq("id", "collision");
  assert.match(await (await request()).text(), /<g:id>watch<\/g:id>/);
});

test("only recorded EUR prices are payable or included in Kariv's German XML", async () => {
  const { db, prices, request } = await fixture();
  await db.from("stores").update({ vat_rates: { DE: 19 } }).eq("id", KARIV_GLAMOUR_STORE_ID);
  for (const [currency, recorded] of [[null, null], ["", null], [" ", null], ["USD", "USD"], [" chf ", "CHF"]]) {
    await db.from("products").update({ currency, sale_price: 75 }).eq("id", "watch");
    const feed = await request("?market=DE&locale=de");
    assert.equal(feed.status, 200);
    assert.ok(!(await feed.text()).includes("<g:id>watch</g:id>"));
    const response = await prices("?slugs=deutsche-uhr");
    assert.equal(response.status, 200);
    const { products, pagination } = await response.json();
    assert.equal(pagination.total, 1);
    assert.equal(products[0].id, "watch");
    assert.deepEqual(products[0].sourcePrice, { price: 90, salePrice: 75, currency: recorded });
    assert.equal(products[0].marketPrice, null);
    assert.equal(products[0].priceIssue, "eur_price_required");
  }
  await db.from("products").update({ currency: " eur " }).eq("id", "watch");
  const [watch] = (await (await prices()).json()).products;
  assert.deepEqual(watch.sourcePrice, { price: 90, salePrice: 75, currency: "EUR" });
  assert.equal(watch.marketPrice.price, 90);
  assert.equal(watch.marketPrice.salePrice, 75);
  assert.equal(watch.marketPrice.netPrice, 75.63);
  assert.equal(watch.marketPrice.includesVat, true);
  const xml = await (await request()).text();
  assert.ok(xml.includes("<g:price>90.00 EUR</g:price>"));
  assert.ok(xml.includes("<g:sale_price>75.00 EUR</g:sale_price>"));
});

test("other stores retain their configured checkout currency and net pricing", async () => {
  const { db, prices } = await fixture(otherId, ["DE"]);
  await db.from("stores").update({ market_currencies: { DE: "USD" }, vat_rates: { DE: 19 } }).eq("id", otherId);
  await db.from("products").update({ currency: "USD" }).eq("id", "watch");
  const response = await prices("?market=DE");
  assert.equal(response.status, 200);
  const [watch] = (await response.json()).products;
  assert.equal(watch.sourcePrice.currency, "USD");
  assert.equal(watch.marketPrice.currency, "USD");
  assert.equal(watch.marketPrice.netPrice, 90);
  assert.equal(watch.marketPrice.price, 107.1);
});

test("public prices paginate the unique German inventory and remove withdrawn watches immediately", async () => {
  const { db, prices } = await fixture();
  const { data: original } = await db.from("products").select().eq("id", "watch").single();
  const second = "00000000-0000-4000-8000-000000000701";
  const hidden = "00000000-0000-4000-8000-000000000702";
  const foreign = "00000000-0000-4000-8000-000000000703";
  for (const [id, changes] of [[second, {}], [hidden, { dealer_user_id: null }], [foreign, { store_id: otherId }]]) {
    await db.from("products").insert({ ...original, id, slug: id, name: "Deutsche Uhr", source_locale: "de",
      description: "Diese Uhr hat ein schwarzes Zifferblatt und ein originales Armband.", stock_quantity: 0,
      created_at: "2040-01-01T12:00:00Z", ...changes });
  }
  const pageOne = await prices("?limit=1");
  assert.equal(pageOne.status, 200);
  assert.equal(pageOne.headers.get("Cache-Control"), "no-store");
  const first = await pageOne.json();
  assert.deepEqual(first.products.map(p => p.id), [second]);
  assert.deepEqual(first.pagination, { page: 1, limit: 1, hasMore: true, total: 2 });
  const last = await (await prices("?limit=1&page=2")).json();
  assert.deepEqual(last.products.map(p => p.slug), ["deutsche-uhr"]);
  assert.equal(last.pagination.hasMore, false);
  const known = await (await prices("?productIds=" + second)).json();
  assert.deepEqual(known.products.map(p => p.id), [second]);
  const unknown = await (await prices("?productIds=" + hidden + "," + foreign)).json();
  assert.deepEqual(unknown.products, []);
  assert.equal(unknown.pagination.total, 0);
  assert.deepEqual((await (await prices("?slugs=deutsche-uhr")).json()).products.map(p => p.id), ["watch"]);
  await db.from("products").update({ status: "draft" }).eq("id", second);
  assert.equal((await (await prices()).json()).pagination.total, 1);
  await db.from("dealer_applications").update({ status: "rejected" }).eq("id", "dealer-approval");
  assert.equal((await (await prices()).json()).pagination.total, 0);
});

test("the XML quota is inclusive, and an excess fails the whole fetch", async () => {
  const { db, request } = await fixture(KARIV_GLAMOUR_STORE_ID, ["DE"], null, { threshold: "1" });
  await db.from("stores").update({ google_content_language: "de" }).eq("id", KARIV_GLAMOUR_STORE_ID);
  const { data: product } = await db.from("products").select().eq("id", "watch").single();
  assert.equal((await request()).status, 200);
  await db.from("products").insert({ ...product, id: "second", source_locale: "de", slug: "second", name: "Zweite Uhr", description: "Diese Uhr hat ein blaues Zifferblatt und ein Stahlarmband." });
  const exceeded = await request();
  assert.equal(exceeded.status, 503);
  assert.doesNotMatch(await exceeded.text(), /<item>/);
});

test("catalog and translation outages return retryable errors, never a successful partial feed", async () => {
  for (const table of ["products", "translations", "categories", "dealer_applications", "brands", "kariv_invoice_checkout_ready_dealers"]) {
    const { request } = await fixture(KARIV_GLAMOUR_STORE_ID, ["DE"], null, { fail: table });
    const response = await request();
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("Retry-After"), "60");
    assert.doesNotMatch(await response.text(), /<rss/);
  }
});

test("complete snapshots withdraw all previous offers when German copy or eligible stock disappears", async () => {
  const { db, request } = await fixture();
  await db.from("translations").delete().eq("entity_type", "product");
  const noCopy = await request();
  assert.equal(noCopy.status, 200);
  assert.doesNotMatch(await noCopy.text(), /<item>/);
  await db.from("products").update({ stock_quantity: 0 }).eq("store_id", KARIV_GLAMOUR_STORE_ID);
  const empty = await request();
  assert.equal(empty.status, 200);
  assert.doesNotMatch(await empty.text(), /<item>/);
});

test("standard XML still needs checkout readiness and all required fields on every fetch", async t => {
  const mode = process.env.KARIV_GMC_ACCOUNT_MODE;
  t.after(() => { process.env.KARIV_GMC_ACCOUNT_MODE = mode; });
  process.env.KARIV_GMC_ACCOUNT_MODE = "standard";
  const held = "002c9afd-a71f-482f-a160-5c9e91a9d2e8";
  const readyDealers = [];
  const { db, request, reads } = await fixture(KARIV_GLAMOUR_STORE_ID, ["DE"], null, {readyDealers});
  const { data: watch } = await db.from("products").select().eq("id", "watch").single();
  await db.from("products").insert({...watch, id:held, slug:"bestehende-uhr", source_locale:"de", name:"Bestehende Uhr",
    description:"Diese mechanische Uhr hat ein blaues Zifferblatt und ein originales Stahlarmband.", attributes:{}});
  const xml = async () => {
    const res = await request();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("X-Kariv-Feed-Policy"), "seller-checkout-v2");
    return res.text();
  };
  assert.doesNotMatch(await xml(), /<item>/);
  await db.from("products").update({status:"draft"}).eq("id","watch");
  reads.length = 0;
  await db.from("products").update({price:120, attributes:watch.attributes}).eq("id",held);
  assert.doesNotMatch(await xml(), /<item>/);
  assert.ok(reads.includes("kariv_invoice_checkout_ready_dealers"));
  readyDealers.push("dealer");
  assert.match(await xml(), /120\.00 EUR/);
  await db.from("products").update({attributes:{}}).eq("id",held);
  assert.doesNotMatch(await xml(), /<item>/);
  await db.from("products").update({attributes:watch.attributes}).eq("id",held);
  await db.from("products").update({stock_quantity:0}).eq("id",held);
  assert.doesNotMatch(await xml(), /<item>/);
  await db.from("products").update({stock_quantity:1}).eq("id",held);
  await db.from("dealer_applications").update({status:"rejected"}).eq("id","dealer-approval");
  assert.doesNotMatch(await xml(), /<item>/);
});

test("other stores keep source and translated XML URLs", async () => {
  const { request } = await fixture(otherId);
  const original = await request("");
  assert.equal(original.headers.get("Content-Language"), "en");
  assert.match(await original.text(), /English description/);
  const czech = await request("?market=CZ&locale=cs");
  assert.equal(czech.headers.get("Content-Language"), "cs");
  assert.match(await czech.text(), /Český popis/);
});

test("a current approved business name and positive invoice checkout policy revision are mandatory", async () => {
  const {db, request} = await fixture();
  for (const company_name of ["43 Quai Perrache, 69002 Lyon", "9 rue de Paris", "Händler"]) {
    await db.from("dealer_applications").update({company_name}).eq("id","dealer-approval");
    const response = await request();
    assert.equal(response.status, 200);
    assert.doesNotMatch(await response.text(), /<item>|Perrache|dealer-approval/);
  }
  const invalid = await fixture(KARIV_GLAMOUR_STORE_ID, ["DE"], null, {revision:0});
  assert.equal((await invalid.request()).status,503);
});

test("invoice checkout publishes localized dial colors only while the dealer is eligible", async () => {
  const readyDealers = ["dealer"];
  const { db, request } = await fixture(KARIV_GLAMOUR_STORE_ID, ["DE"], null, { readyDealers });
  for (const [color, expected] of [["Turquoise", "Türkis"], ["Light Blue", "Hellblau"], ["Blue/Silver", "Blau/Silber"]]) {
    await db.from("products").update({
      attributes: { "Dial Color": color, Gender: "Men", "Age group": "adult" },
    }).eq("id", "watch");
    const response = await request();
    assert.equal(response.status, 200);
    assert.ok((await response.text()).includes("<g:color>" + expected + "</g:color>"));
  }
  readyDealers.length = 0;
  const response = await request();
  assert.equal(response.status, 200);
  assert.doesNotMatch(await response.text(), /<item>/);
});

test("only the case and dial supply watch facts when generic or bracelet fields disagree", async () => {
  const {db, request} = await fixture();
  const {data:watch} = await db.from("products").select().eq("id","watch").single();
  for (const [material,label] of [["White Gold","Weißgold"],["Titanium","Titan"],["Ceramic","Keramik"],["",""]]) {
    await db.from("products").update({attributes:{ ...watch.attributes, "Case Material":material, Material:"Steel",
      "Bracelet Material":"Leather", "Dial Color":"Salmon", Color:"Brown"}}).eq("id","watch");
    const xml = await (await request()).text();
    assert.ok(xml.includes("<g:color>Lachsfarben</g:color>"));
    assert.equal(xml.match(/<g:material>([^<]+)/)?.[1] ?? "",label);
  }
});

test("holds apply only to the two disputed watches and leave other listings of the same reference eligible", async () => {
  const {db, request} = await fixture();
  const {data: watch} = await db.from("products").select().eq("id","watch").single();
  for (const [id, reference_number] of [
    ["cacafa00-9e0f-40e9-b67e-57fe011aad36","IW500107"],
    ["4cacce1b-7463-46c9-846a-b97e0841a87a","Q622656J"],
  ]) {
    await db.from("products").insert({...watch, id, reference_number, slug:"zweite-"+reference_number.toLowerCase(),
      source_locale:"de", name:"Uhr "+reference_number, description:"Diese Uhr hat ein blaues Zifferblatt und ein Lederarmband."});
    await db.from("products").update({reference_number}).eq("id","watch");
    await db.from("translations").update({value:"Deutsche Uhr " + reference_number})
      .eq("entity_id","watch").eq("locale","de").eq("field_name","name");
    const xml = await (await request()).text();
    assert.deepEqual([...xml.matchAll(/<g:id>([^<]+)</g)].map(match => match[1]), ["watch"]);
    assert.ok(xml.includes(reference_number));
  }
});

test("conflicting landing copy stays excluded even with a clean German Merchant override", async () => {
  const {db, request} = await fixture();
  await db.from("products").update({google_description:"Available"}).eq("id","watch");
  await db.from("translations").insert({store_id:KARIV_GLAMOUR_STORE_ID, entity_type:"product",entity_id:"watch",
    locale:"de",field_name:"google_description",value:"Diese Uhr hat ein blaues Zifferblatt und ein originales Armband."});
  await db.from("translations").update({value:"Diese Uhr hat ein blaues Zifferblatt und ein Lederarmband. VP: 14000"})
    .eq("entity_id","watch").eq("locale","de").eq("field_name","description");
  assert.doesNotMatch(await (await request()).text(), /<item>/);
});

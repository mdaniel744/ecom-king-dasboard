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
import * as identifiers from "../lib/product-identifiers.ts";
import * as html from "../lib/html.ts";
import * as policy from "../lib/kariv-gmc-policy.ts";
import * as guard from "../lib/kariv-gmc-guard.ts";
import { KARIV_GLAMOUR_STORE_ID } from "../lib/tenant-ids.js";

const require = createRequire(import.meta.url);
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
    id, domain, name: "Watches", google_content_language: "en",
    enabled_locales: ["de", "cs"], google_push_locales: ["en", "cs"], google_feed_label: markets[0],
    google_feed_labels: markets, product_url_path: "product", product_url_path_overrides: {},
    source_locale_has_prefix: true,
  });
  await db.from("products").insert({
    id: "watch", store_id: id, status: "active", stock_quantity: 1, price: 90, currency: "EUR", condition: "used",
    images: ["https://watches.example/watch.jpg"], name: "English watch", description: "English description.",
    slug: "watch", brand: "Brand", category_id: "category",
  });
  await db.from("categories").insert({ id: "category", store_id: id, name: "Watches" });
  for (const [locale, fields, category] of [
    ["de", { name: "Deutsche Uhr", description: "Deutsche Beschreibung.", slug: "deutsche-uhr" }, "Armbanduhren"],
    ["cs", { name: "České hodinky", description: "Český popis.", slug: "ceske-hodinky" }, "Hodinky"],
  ]) {
    for (const [field_name, value] of Object.entries(fields)) {
      await db.from("translations").insert({ store_id: id, entity_type: "product", entity_id: "watch", locale, field_name, value });
    }
    await db.from("translations").insert({ store_id: id, entity_type: "category", entity_id: "category", locale, field_name: "name", value: category });
  }
  const reads = [];
  const imports = {
    "server-only": {}, "google-auth-library": {}, "@/lib/merchant-rules": {},
    "@/lib/merchant-api-client": {}, "@/lib/kariv-gmc-policy": policy,
    "@/lib/kariv-gmc-guard": { karivGmcQuotaThreshold: () => guard.karivGmcQuotaThreshold(options.threshold) },
    "@/lib/supabase-admin": { supabaseAdmin: { from(table) {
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
  return { db, request, reads };
}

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
    assert.ok(xml.includes("<g:link>https://24kariv.com/de/product/watch</g:link>"));
    assert.doesNotMatch(xml, /English watch|de\/product\/deutsche-uhr/);
  }
  await db.from("products").update({ sku: "new-sku", slug: "new-slug", sale_price: 70 }).eq("id", "watch");
  const xml = await (await request()).text();
  assert.ok(xml.includes("<g:id>watch</g:id>") && xml.includes("/de/product/new-slug") && xml.includes("70.00 EUR"));
});

test("other markets, other languages and ambiguous parameters cannot generate Kariv XML", async () => {
  const { request, reads } = await fixture();
  for (const query of ["?locale=en", "?market=AT", "?locale=cs&market=CZ", "?locale=de&locale=en", "?market=DE&market=CZ"]) {
    assert.equal((await request(query)).status, 400, query);
  }
  assert.ok(!reads.includes("products"));
  assert.equal((await (await fixture(KARIV_GLAMOUR_STORE_ID, ["CZ"])).request()).status, 400);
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
      brand_id: "brand", attributes: { Gender: "Unbekannt", Material: "Stahl" } },
    sold: { status: "sold" }, reserved: { attributes: { Availability: "Reserved" } },
    draft: { status: "draft" }, archived: { status: "archived" }, zero: { stock_quantity: 0 },
    free: { price: 0 }, broken: { images: ["data:broken"] }, foreign: { currency: "CZK" }, untranslated: {},
  };
  await db.from("brands").insert({ id: "brand", store_id: KARIV_GLAMOUR_STORE_ID, name: "Rolex" });
  for (const [id, changes] of Object.entries(cases)) {
    await db.from("products").insert({ ...product, id, ...changes });
    if (id !== "untranslated") await db.from("translations").insert(rows.map((row) => ({
      store_id: row.store_id, locale: row.locale, entity_type: "product", field_name: row.field_name,
      entity_id: id, value: row.field_name === "name" ? "Uhr mit ]]\u0003> Zeichen" : row.value,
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
  assert.doesNotMatch(xml, /<g:gender>/);
  await db.from("products").update({ stock_quantity: 0 }).eq("id", "watch");
  const afterSale = await (await request()).text();
  assert.doesNotMatch(afterSale, /<g:id>watch<\/g:id>/);
});

test("the XML quota is inclusive, and an excess fails the whole fetch", async () => {
  const { db, request } = await fixture(KARIV_GLAMOUR_STORE_ID, ["DE"], null, { threshold: "1" });
  await db.from("stores").update({ google_content_language: "de" }).eq("id", KARIV_GLAMOUR_STORE_ID);
  const { data: product } = await db.from("products").select().eq("id", "watch").single();
  assert.equal((await request()).status, 200);
  await db.from("products").insert({ ...product, id: "second" });
  const exceeded = await request();
  assert.equal(exceeded.status, 503);
  assert.doesNotMatch(await exceeded.text(), /<item>/);
});

test("catalog and translation outages return retryable errors, never a successful partial feed", async () => {
  for (const table of ["products", "translations", "categories"]) {
    const { request } = await fixture(KARIV_GLAMOUR_STORE_ID, ["DE"], null, { fail: table });
    const response = await request();
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("Retry-After"), "60");
    assert.doesNotMatch(await response.text(), /<rss/);
  }
});

test("missing all German copy pauses a nonempty catalog; genuinely empty stock produces an empty feed", async () => {
  const { db, request } = await fixture();
  await db.from("translations").delete().eq("entity_type", "product");
  assert.equal((await request()).status, 503);
  await db.from("products").update({ stock_quantity: 0 }).eq("store_id", KARIV_GLAMOUR_STORE_ID);
  const empty = await request();
  assert.equal(empty.status, 200);
  assert.doesNotMatch(await empty.text(), /<item>/);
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

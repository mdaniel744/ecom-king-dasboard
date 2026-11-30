import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as locales from "../lib/merchant-locales.ts";
import * as translations from "../lib/merchant-translations.ts";
import * as apparel from "../lib/merchant-apparel.ts";
import * as identifiers from "../lib/product-identifiers.ts";
import * as html from "../lib/html.ts";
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
async function fixture(id = KARIV_GLAMOUR_STORE_ID, markets = ["CZ", "DE"]) {
  const db = loadModule("../lib/local-demo.ts", { "server-only": {} }).createLocalDemoClient();
  await db.from("stores").insert({
    id, domain: "watches.example", name: "Watches", google_content_language: "en",
    enabled_locales: ["de", "cs"], google_push_locales: ["en", "cs"], google_feed_label: markets[0],
    google_feed_labels: markets, product_url_path: "product", product_url_path_overrides: {},
    source_locale_has_prefix: true,
  });
  await db.from("products").insert({
    id: "watch", store_id: id, status: "active", price: 90, currency: "EUR", condition: "used",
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
    "@/lib/supabase-admin": { supabaseAdmin: { from(table) { reads.push(table); return db.from(table); } } },
    "@/lib/merchant-locales": locales, "@/lib/merchant-apparel": apparel, "@/lib/merchant-translations": translations,
    "@/lib/product-identifiers": identifiers, "@/lib/html": html,
    "@/lib/market-pricing": { createMarketPriceConverter: async (market) => ({
      convert: (amount) => ({ amount, currency: market === "DE" ? "EUR" : "CZK" }),
    }) },
  };
  imports["@/lib/google-merchant"] = loadModule("../lib/google-merchant.ts", imports);
  const { GET } = loadModule("../app/api/feeds/[storeId]/google.xml/route.ts", imports);
  function request(query) {
    return GET(new Request(`https://dashboard.example/api/feeds/${id}/google.xml${query}`), { params: Promise.resolve({ storeId: id }) });
  }
  return { db, request, reads };
}

test("legacy and mismatched Kariv URLs are rejected before reading any offers", async () => {
  const { request, reads } = await fixture();
  for (const query of ["", "?market=DE", "?locale=", "?locale=en", "?market=CZ&locale=cs",
    "?locale=de&market=CZ", "?locale=de&locale=en", "?locale=de&market=DE&market=CZ"]) {
    const response = await request(query);
    assert.equal(response.status, 400, query);
    assert.equal(response.headers.get("Cache-Control"), "no-store", query);
    assert.doesNotMatch(await response.text(), /<item>/, query);
  }
  assert.deepEqual(new Set(reads), new Set(["stores"]));
});

test("an explicit German Kariv source returns translated text, category, canonical German link and DE pricing", async () => {
  const { request, db } = await fixture();
  for (const query of ["?locale=de", "?market=DE&locale=de"]) {
    const response = await request(query);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Language"), "de");
    const xml = await response.text();
    for (const value of ["<language>de</language>", "Deutsche Uhr", "Deutsche Beschreibung.", "Armbanduhren",
      "https://watches.example/de/product/watch", "90.00 EUR", "de / DE"]) assert.ok(xml.includes(value), value);
    assert.doesNotMatch(xml, /English description|Český popis|CZK|\/en\/product|\/cs\/product/);
  }
  await db.from("translations").delete().eq("entity_type", "product").eq("locale", "de").eq("field_name", "description");
  assert.equal((await request("?locale=de")).status, 503);
});

test("Kariv cannot offer an unconfigured Germany market, while another tenant keeps source and translated XML URLs", async () => {
  const closed = await fixture(KARIV_GLAMOUR_STORE_ID, ["CZ"]);
  assert.equal((await closed.request("?locale=de")).status, 400);
  const { request } = await fixture(otherId);
  const original = await request("");
  assert.equal(original.headers.get("Content-Language"), "en");
  assert.match(await original.text(), /English description/);
  const czech = await request("?market=CZ&locale=cs");
  assert.equal(czech.headers.get("Content-Language"), "cs");
  assert.match(await czech.text(), /Český popis/);
});

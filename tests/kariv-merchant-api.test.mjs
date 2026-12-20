import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as karivLinks from "../lib/kariv-product-url.ts";
import * as locales from "../lib/merchant-locales.ts";
import * as translations from "../lib/merchant-translations.ts";
import { stripHtml } from "../lib/html.ts";
import { KARIV_GLAMOUR_STORE_ID } from "../lib/tenant-ids.js";

const store = {
  id: KARIV_GLAMOUR_STORE_ID, domain: "24kariv.com", google_merchant_id: "test", google_merchant_datasource_id: "source",
  google_content_language: "en", enabled_locales: ["de", "cs"], google_push_locales: ["en", "cs"],
  google_feed_labels: ["CZ", "DE"], google_feed_label: "CZ", product_url_path: "product",
};
const product = {
  id: "51380611-0ccb-4e24-8350-434b0d0ae586", store_id: store.id, stock_quantity: 1,
  name: "Steel watch", description: "Blue dial.", slug: "steel-watch", price: 50,
  currency: "EUR", status: "active", condition: "used", images: ["https://example.test/watch.jpg"],
};
const german = { name: "Stahluhr", description: "Blaues Zifferblatt.", slug: "stahluhr" };
const source = readFileSync(new URL("../lib/google-merchant.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText;

function fixture(fields = german, requestError) {
  const requests = [];
  const reads = [];
  const authCalls = [];
  const query = {
    select() { return this; }, eq() { return this; }, order() { return this; },
    in(key, values) { if (key === "locale") reads.push(values); return this; },
    async range() {
      const data = Object.entries(fields).map(([field_name, value]) => ({
        entity_id: product.id, locale: "de", field_name, value,
      }));
      return { data, count: data.length, error: null };
    },
  };
  const dependencies = {
    "server-only": {},
    "@/lib/kariv-product-url": karivLinks,
    "@/lib/merchant-api-client": {
      GoogleMerchantConfigError: class extends Error {},
      getMerchantAuthClient: () => {
        authCalls.push(true);
        return { request: async (call) => {
          requests.push(call);
          if (requestError) throw requestError;
          return { data: { name: call.data?.contentLanguage } };
        } };
      },
    },
    "@/lib/supabase-admin": { supabaseAdmin: { from: () => query } },
    "@/lib/merchant-locales": locales, "@/lib/merchant-translations": translations, "@/lib/html": { stripHtml },
    "@/lib/market-pricing": { convertPriceForMarket: (amount, currency) => ({ amount, currency }) },
    "@/lib/merchant-rules": { checkProductForMerchant: () => [], hasBlockingIssues: () => false },
    "@/lib/product-identifiers": { resolveProductMpn: () => null },
    "@/lib/merchant-apparel": { merchantApparelApiAttributes: () => ({}) },
  };
  const mod = { exports: {} };
  compileFunction(compiled, ["require", "module", "exports", "process", "setTimeout"])(key => {
    assert.ok(key in dependencies, key);
    return dependencies[key];
  }, mod, mod.exports, {
    env: { GOOGLE_MERCHANT_SERVICE_ACCOUNT_KEY: JSON.stringify({ client_email: "fake@example.test", private_key: "fixture" }) },
  }, resolve => resolve());
  return { api: mod.exports, requests, reads, authCalls };
}

test("Kariv API writes stop before credentials, translations or HTTP even for eligible watches", async () => {
  const { api, requests, reads, authCalls } = fixture();
  for (const currentStore of [store, { ...store, google_merchant_id: null, google_feed_labels: [] }]) {
    for (const edit of [{}, { status: "sold" }, { slug: "renamed" }, { stock_quantity: 0 }]) {
      await assert.rejects(api.upsertGoogleProduct(currentStore, { ...product, ...edit }), /scheduled XML feed/);
    }
    await assert.rejects(api.deleteGoogleProduct(currentStore, product.id), /scheduled XML feed/);
  }
  assert.deepEqual([authCalls, requests, reads], [[], [], []]);
});

test("other stores keep source plus opted-in locales, their configured market and localized slugs", async () => {
  const other = { ...store, id: "other-store", google_feed_labels: ["DE"], google_push_locales: ["de"] };
  const { api, requests } = fixture();
  await api.upsertGoogleProduct(other, product);
  assert.deepEqual(requests.map(({ data }) => [data.contentLanguage, data.feedLabel, data.productAttributes.link]), [
    ["en", "DE", "https://24kariv.com/product/steel-watch"], ["de", "DE", "https://24kariv.com/de/product/stahluhr"],
  ]);
});

test("shared Google permission and quota errors stop before trying other languages", async () => {
  const other = { ...store, id: "other-store", google_feed_labels: ["DE"], google_push_locales: ["de"] };
  for (const status of [401, 403, 429]) {
    const { api, requests } = fixture(german, { response: { status } });
    await assert.rejects(api.upsertGoogleProduct(other, product), err =>
      err instanceof api.GoogleMerchantConfigError && /denied access|request limit/.test(err.message));
    assert.equal(requests.length, 1);
  }
});

test("Merchant submissions share the group deadline and never start after it expires", async () => {
  const other = { ...store, id: "other-store", google_feed_labels: ["DE"], google_push_locales: ["de"] };
  const { api, requests } = fixture();
  const stop = new AbortController();
  await api.upsertGoogleProduct(other, product, null, stop.signal);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(call => call.signal === stop.signal));
  stop.abort();
  await assert.rejects(api.upsertGoogleProduct(other, product, null, stop.signal), { name: "AbortError" });
  assert.equal(requests.length, 2);
});

test("other stores can still remove their configured API offers", async () => {
  const other = { ...store, id: "other-store", google_feed_labels: ["DE"], google_push_locales: ["de"] };
  const { api, requests } = fixture();
  await api.deleteGoogleProduct(other, product.id);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(({ method }) => method === "DELETE"));
  assert.match(requests[0].url, /en~DE~/);
  assert.match(requests[1].url, /de~DE~/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as locales from "../lib/merchant-locales.ts";
import * as policy from "../lib/kariv-gmc-policy.ts";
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

function fixture(fields = german, deletionResults = []) {
  const requests = [];
  const reads = [];
  const deletes = [];
  const query = {
    select() { return this; }, eq() { return this; }, order() { return this; },
    in(key, values) { if (key === "locale") reads.push(values); return this; },
    async range() {
      const data = Object.entries(fields).map(([field_name, value]) => ({
        entity_id: product.id, locale: "de", field_name, value,
      }));
      return { data, error: null };
    },
  };
  const dependencies = {
    "server-only": {}, "@/lib/kariv-gmc-policy": policy,
    "@/lib/merchant-api-client": {
      GoogleMerchantConfigError: class extends Error {},
      getMerchantAuthClient: () => ({ request: async (call) => {
        requests.push(call);
        return { data: { name: call.data.contentLanguage } };
      } }),
      deleteMerchantInput: async (accountId, source, identity) => {
        deletes.push({ accountId, source, identity });
        const next = deletionResults.shift();
        if (next instanceof Error) throw next;
        return next || "absent";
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
  return { api: mod.exports, requests, reads, deletes };
}

test("Kariv pushes one German/Germany offer with German copy and its canonical storefront URL", async () => {
  const { api, requests, reads } = fixture();
  assert.deepEqual(await api.upsertGoogleProduct(store, product), { name: "de" });
  assert.deepEqual(reads, [["de"]]);
  assert.equal(requests.length, 1);
  const { data, url, method } = requests[0];
  assert.equal(method, "POST");
  assert.match(url, /productInputs:insert/);
  assert.deepEqual([data.offerId, data.contentLanguage, data.feedLabel], [product.id, "de", "DE"]);
  assert.equal(data.productAttributes.title, german.name);
  assert.equal(data.productAttributes.description, german.description);
  assert.equal(data.productAttributes.link, "https://24kariv.com/de/product/steel-watch");
  assert.equal(data.productAttributes.price.currencyCode, "EUR");
});

test("a missing German description or unavailable Germany market aborts before any submission", async () => {
  const { api, requests, reads } = fixture({ name: german.name });
  await assert.rejects(api.upsertGoogleProduct(store, product), /\[de\/DE\] Missing de product title or description/);
  await assert.rejects(api.upsertGoogleProduct({ ...store, google_feed_labels: ["CZ"] }, product), /Configure Germany/);
  assert.deepEqual(reads, [["de"]]);
  assert.deepEqual(requests, []);
});

test("other stores keep source plus opted-in locales, their configured market and localized slugs", async () => {
  const other = { ...store, id: "other-store", google_feed_labels: ["DE"], google_push_locales: ["de"] };
  const { api, requests } = fixture();
  await api.upsertGoogleProduct(other, product);
  assert.deepEqual(requests.map(({ data }) => [data.contentLanguage, data.feedLabel, data.productAttributes.link]), [
    ["en", "DE", "https://24kariv.com/product/steel-watch"], ["de", "DE", "https://24kariv.com/de/product/stahluhr"],
  ]);
});

test("Kariv edits reuse the original UUID and canonical German destination", async () => {
  const { api, requests } = fixture();
  await api.upsertGoogleProduct({ ...store, domain: null }, product);
  await api.upsertGoogleProduct({ ...store, domain: "invalid.example" }, {
    ...product, name: "Dealer changed the title", sku: "new-stock-code", price: 95,
  });
  for (const { data } of requests) {
    assert.deepEqual([data.offerId, data.feedLabel, data.contentLanguage], [product.id, "DE", "de"]);
    assert.equal(data.productAttributes.link, "https://24kariv.com/de/product/steel-watch");
  }
});

test("unapproved, unavailable, foreign and malformed Kariv watches never reach the API", async () => {
  const { api, requests, reads } = fixture();
  for (const change of [
    ...["sold", "reserved", "archived", "draft", "rejected", "delisted"].map(status => ({ status })),
    ...[0, -1, null, Infinity, "1"].map(stock_quantity => ({ stock_quantity })),
    ...["Reserved", "Sold", "Coming Soon", "Out of Stock", "Rejected"].map(Availability => ({ attributes: { Availability } })),
    { store_id: "another-store" }, { id: "mutable-sku" },
  ]) {
    await assert.rejects(api.upsertGoogleProduct(store, { ...product, ...change }), api.GoogleMerchantValidationError);
  }
  assert.deepEqual(reads, []);
  assert.deepEqual(requests, []);
  for (const Availability of [undefined, "", "In Stock", " in_stock "]) {
    assert.ok(policy.isKarivEligible({ ...product, attributes: { Availability, Authentication: "Pending" } }));
  }
});

test("withdrawal covers canonical, known historical and matching persisted identity on the configured source", async () => {
  const { api, deletes } = fixture(german, ["deleted", "absent", "deleted"]);
  const saved = "accounts/test/productInputs/" + Buffer.from(`cs~CZ~${product.id}`).toString("base64url");
  assert.deepEqual(await api.deleteKarivGoogleOffers(store, product.id, saved), { deleted: 2, absent: 1 });
  assert.deepEqual(deletes.map(d => [d.identity.contentLanguage, d.identity.feedLabel]), [["de", "DE"], ["en", "DE"], ["cs", "CZ"]]);
  assert.ok(deletes.every(d => d.accountId === "test" && d.source === "accounts/test/dataSources/source" && d.identity.offerId === product.id));
});

test("withdrawal ignores foreign or mismatched saved identities and reports partial failure", async () => {
  for (const saved of [`accounts/other/productInputs/cs~CZ~${product.id}`, "accounts/test/productInputs/cs~CZ~different-watch"]) {
    const { api, deletes } = fixture();
    assert.deepEqual(await api.deleteKarivGoogleOffers(store, product.id, saved), { deleted: 0, absent: 2 });
    assert.equal(deletes.length, 2);
  }
  const { api, deletes } = fixture(german, ["deleted", new Error("Permission denied")]);
  await assert.rejects(api.deleteKarivGoogleOffers(store, product.id), (error) => {
    return error instanceof api.KarivGoogleDeleteError && error.deleted === 1 && error.absent === 0 && /Permission denied/.test(error.message);
  });
  await assert.rejects(api.deleteKarivGoogleOffers({ ...store, id: "other" }, product.id));
  assert.equal(deletes.length, 2);
});

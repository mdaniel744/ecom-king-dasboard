import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { z } from "zod";
import { KARIV_GLAMOUR_STORE_ID as storeId } from "../lib/tenant-ids.js";
import * as locales from "../lib/merchant-locales.ts";
import * as queue from "../lib/merchant-sync-queue.ts";
import { karivEligibilityIssue } from "../lib/kariv-gmc-policy.ts";
import { karivMerchantInput } from "../lib/kariv-merchant-input.ts";
import { KarivMerchantRemoteError } from "../lib/kariv-merchant-remote.ts";

const source = "accounts/123/dataSources/456";
const foreign = "accounts/123/dataSources/789";
const ids = Array.from({ length: 6 }, (_, i) => "00000000-0000-4000-8000-00000000000" + i);
const [a, b, c, d, e, f] = ids;
const path = "../app/dashboard/market/google-merchant-center/sync-actions.ts";
const { outputText } = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const run = compileFunction(outputText, ["exports", "require"]);

function fixture() {
  const store = { id: storeId, google_merchant_id: "123", google_merchant_datasource_id: "456",
    google_content_language: "de", google_feed_labels: ["DE"] };
  const form = new FormData();
  form.set("store_id", storeId);
  form.set("google_merchant_id", "123");
  form.set("google_merchant_datasource_id", "456");
  const products = ids.map(id => ({ id, name: "Uhr " + id, store_id: storeId, brand_id: "brand", category_id: "watch",
    status: "active", stock_quantity: 1, price: 123, condition: "used", images: ["https://example.test/watch"] }));
  const offers = new Map(products.slice(0, 3).map(product => [product.id, {
    product, text: { name: product.name, description: "Stahluhr" }, externalSellerId: "verified",
    apparel: { color: "Blau" }, identifiers: {},
  }]));
  const inventory = { products, offers, brands: new Map([["brand", "Marke"]]), account: { mode: "multi-seller" },
    skipped: {}, corrections: [] };
  const client = {};
  const state = { store, form, inventory, remote: new Map(), checked: 0, reads: 0, sent: [],
    check: { success: true }, errors: new Map(), limit: 100 };
  const mocks = {
    zod: { z },
    "@/lib/action-result": { ok: data => ({ success: true, data }) },
    "@/lib/validation": { ValidationError: class extends Error {} },
    "@/lib/get-current-store": { getCurrentStore: async () => store },
    "@/lib/merchant-locales": locales,
    "@/lib/merchant-sync-queue": queue,
    "@/lib/kariv-gmc-policy": { karivEligibilityIssue },
    "@/lib/kariv-gmc-guard": { karivGmcQuotaThreshold: () => state.limit },
    "@/lib/merchant-api-client": { getMerchantAuthClient: () => client },
    "@/lib/supabase-admin": { supabaseAdmin: {} },
    "./source-actions": { checkKarivMerchantSource: async () => { state.checked++; return state.check; } },
    "@/lib/kariv-feed-inventory": { loadKarivFeedInventory: async () => inventory },
    "@/lib/kariv-public-inventory": { loadKarivRows: async () => [
      { id: "root", name: "Uhren" }, { id: "watch", name: "Armbanduhren", parent_id: "root" },
    ] },
    "@/lib/merchant-translations": {},
    "@/lib/kariv-merchant-input": { karivMerchantInput },
    "@/lib/kariv-merchant-remote": {
      KarivMerchantRemoteError,
      readKarivProducts: async (auth, account) => {
        state.reads++;
        assert.equal(auth, client);
        assert.equal(account, "123");
        if (state.readError) throw state.readError;
        return state.remote;
      },
      sendKarivInput: async (auth, account, target, input) => {
        assert.equal(auth, client);
        state.sent.push({ account, target, input });
        if (state.errors.has(input.offerId)) throw state.errors.get(input.offerId);
      },
    },
  };
  const actions = {};
  run(actions, key => { assert.ok(key in mocks, key); return mocks[key]; });
  state.review = () => actions.reviewKarivProducts(form);
  state.sync = selection => actions.syncKarivProducts(form, selection);
  return state;
}

test("review distinguishes processed, eligible, matched and conflicting offers and counts overlapping blockers once", async () => {
  const s = fixture();
  s.remote.set(a, { dataSource: source }).set(b, { dataSource: foreign }).set(d, { dataSource: source });
  s.inventory.products[5].stock_quantity = 0;
  s.inventory.skipped = { color: 1, seller_identity: 1, unavailable: 1 };
  s.inventory.corrections = [
    { id: d, excluded: true, fields: ["color", "checkout_unavailable", "seller_identity"] },
    { id: e, excluded: true, fields: ["seller_identity", "checkout_unavailable"] },
    { id: a, excluded: false, fields: ["verify_mpn"] },
  ];
  const { success, data } = await s.review();
  assert.equal(success, true);
  assert.deepEqual(data, {
    active: 6, readyIds: [a, c], processed: 2, matched: 1, conflicts: 1, paused: false,
    reasons: { color: 1, seller_identity: 2, checkout_unavailable: 2, unavailable: 1 },
    unavailable: [{ id: f, name: "Uhr " + f, reason: karivEligibilityIssue(s.inventory.products[5]) }],
  });
  assert.deepEqual(s.sent, []);
});

test("unavailable count includes watches excluded earlier for missing German copy", async () => {
  const s = fixture();
  s.inventory.products[4].stock_quantity = 0;
  s.inventory.products[5].stock_quantity = 0;
  s.inventory.skipped = { missing_german_title: 1, unavailable: 1 };
  const { data } = await s.review();
  assert.deepEqual(data.unavailable.map(row => row.id), [e, f]);
  assert.deepEqual(data.reasons, { missing_german_title: 1, unavailable: 2 });
  assert.deepEqual(s.sent, []);
});

test("review and sync require the current Kariv store, both saved IDs and Germany before connecting", async () => {
  for (const change of [
    s => { s.store.id = "other"; s.form.set("store_id", "other"); },
    s => s.form.set("store_id", "other"), s => s.form.set("google_merchant_id", "321"),
    s => s.form.set("google_merchant_datasource_id", "654"),
    s => { s.store.google_merchant_id = null; s.form.delete("google_merchant_id"); },
    s => { s.store.google_merchant_datasource_id = ""; s.form.set("google_merchant_datasource_id", ""); },
    s => { s.store.google_feed_labels = ["CZ"]; },
  ]) {
    const s = fixture();
    change(s);
    assert.equal((await s.review()).success, false);
    assert.match((await s.sync([a])).error, /saved 24Kariv|Germany/);
    assert.deepEqual([s.checked, s.reads, s.sent.length], [0, 0, 0]);
  }
});

test("invalid selections, a failed source check and catalog limits all prevent writes", async () => {
  const s = fixture();
  for (const selection of [[], [a, a], ["bad"], ids]) assert.match((await s.sync(selection)).error, /selection/);
  assert.equal(s.checked, 0);
  s.check = { success: false, error: "Wrong primary source." };
  assert.equal((await s.sync([a])).error, s.check.error);
  assert.equal(s.reads, 0);
  s.check = { success: true };
  s.limit = 2;
  assert.match((await s.sync([a])).error, /limit/);
  assert.deepEqual(s.sent, []);
});

test("paused marketplace exports cannot upload even if the inventory contains offers", async () => {
  const s = fixture();
  s.inventory.account.mode = "standard";
  const { data } = await s.review();
  assert.equal(data.paused, true);
  assert.deepEqual(data.readyIds, []);
  assert.match((await s.sync([a])).error, /paused/);
  assert.deepEqual(s.sent, []);
});

test("write rechecks eligibility and ownership after preview and submits only the remaining German offer", async () => {
  const s = fixture();
  const { readyIds } = (await s.review()).data;
  s.inventory.offers.delete(a);
  s.remote.set(b, { dataSource: foreign }).set(c, { dataSource: source });
  const report = await s.sync(readyIds);
  assert.deepEqual([s.checked, s.reads], [2, 2]);
  assert.deepEqual(report.results.map(r => [r.productId, r.status]), [[a, "skipped"], [b, "skipped"], [c, "synced"]]);
  assert.match(report.results[0].error, /feed checks/);
  assert.match(report.results[1].error, /another Google source/);
  assert.deepEqual(s.sent, [{ account: "123", target: source,
    input: karivMerchantInput(s.inventory.offers.get(c), "Marke", "Uhren > Armbanduhren") }]);
});

test("an inconsistent brand, seller, product or tenant assignment cannot be submitted", async () => {
  for (const change of [o => { o.externalSellerId = null; }, o => { o.product.store_id = "other"; },
    o => { o.product.id = b; }, o => { o.product.brand_id = "missing"; }]) {
    const s = fixture();
    change(s.inventory.offers.get(a));
    assert.match((await s.sync([a])).error, /brand, seller or store/);
    assert.deepEqual(s.sent, []);
  }
});

test("a product rejection continues the batch, a shared failure stops it and only unconfirmed IDs retry", async () => {
  const s = fixture();
  s.errors.set(a, new KarivMerchantRemoteError("Review this watch.", 400));
  s.errors.set(c, new KarivMerchantRemoteError("Request limit.", 429));
  let progress;
  const result = await queue.syncMerchantSelection([a, b, c, d], s.sync, new AbortController().signal, p => { progress = p; });
  assert.deepEqual(s.sent.map(call => call.input.offerId), [a, b, c]);
  assert.deepEqual([progress.failed, progress.synced, progress.skipped], [1, 1, 0]);
  assert.equal(progress.issues[0].error, "Review this watch.");
  assert.deepEqual(result, { error: "Request limit.", retryIds: [a, c, d] });
});

test("unknown errors never disclose private details and preserve the confirmed prefix", async () => {
  const s = fixture();
  s.readError = new Error("private database details");
  const review = await s.review();
  assert.equal(review.success, false);
  assert.doesNotMatch(review.error, /private/);
  s.errors.set(b, s.readError);
  s.readError = null;
  const report = await s.sync([a, b, c]);
  assert.deepEqual(report.results.map(row => row.productId), [a]);
  assert.deepEqual(s.sent.map(call => call.input.offerId), [a, b]);
  assert.equal(report.error, review.error);
});

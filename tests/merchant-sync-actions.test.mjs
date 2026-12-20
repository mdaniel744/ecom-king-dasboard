import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { createClient } from "@supabase/supabase-js";
import * as locales from "../lib/merchant-locales.ts";
import * as identifiers from "../lib/product-identifiers.ts";
import * as apparel from "../lib/merchant-apparel.ts";
import * as html from "../lib/html.ts";
import { KARIV_GLAMOUR_STORE_ID } from "../lib/tenant-ids.js";

const require = createRequire(import.meta.url);
const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const store = { id: id(1), domain: "store.example", google_merchant_id: "123", google_merchant_datasource_id: "456" };

function load(path, mocks = {}) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} };
  compileFunction(outputText, ["require", "exports", "module", "setTimeout"])(
    key => key === "zod" ? require(key) : mocks[key] ?? {}, module.exports, module, callback => callback()
  );
  return module.exports;
}

const rules = load("../lib/merchant-rules.ts", {
  "@/lib/merchant-locales": locales, "@/lib/product-identifiers": identifiers,
  "@/lib/merchant-apparel": apparel, "@/lib/html": html,
});

class GoogleMerchantConfigError extends Error {}

function fixture({ currentStore = store, googleError, configError, writeError, readError, afterSubmit } = {}) {
  const calls = [], requests = [];
  const rows = [11, 12, 13, 14, 15, 16].map(n => ({
    id: id(n), store_id: n === 14 ? id(2) : store.id, family_id: n === 13 ? id(4) : id(3),
    status: n === 12 ? "draft" : "active", name: "Shirt " + n, price: 49, currency: "EUR",
    images: ["https://store.example/shirt.jpg"], attributes: {}, updated_at: "2026-01-01T00:00:00Z",
  }));
  // Exercise real PostgREST filters and error handling, with no live requests.
  const db = createClient("https://db.example.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => {
      const params = new URL(url).searchParams;
      requests.push({ method: init.method, params });
      const matches = rows.filter(row => [...params].every(([field, filter]) => {
        if (filter.startsWith("eq.")) return String(row[field]) === filter.slice(3);
        if (filter.startsWith("in.(")) return filter.slice(4, -1).split(",").includes(row[field]);
        return true;
      }));
      if (init.method === "GET" && !readError) return Response.json(matches);
      if (init.method !== "PATCH" || params.get("id") === "eq." + writeError) {
        return Response.json({ message: "Storage unavailable" }, { status: 400 });
      }
      for (const row of matches) Object.assign(row, JSON.parse(init.body));
      return Response.json(matches.map(({ id }) => ({ id })));
    } },
  });
  const actions = load("../app/dashboard/products/actions.ts", {
    "@/lib/merchant-rules": rules, "@/lib/merchant-locales": locales,
    "@/lib/merchant-sync-queue": load("../lib/merchant-sync-queue.ts"),
    "@/lib/get-current-store": { getCurrentStore: async () => currentStore },
    "@/lib/supabase-admin": { supabaseAdmin: db },
    "@/lib/merchant-product-type": { buildMerchantProductType: async () => null },
    "@/lib/google-merchant": {
      GoogleMerchantConfigError, GoogleMerchantValidationError: class extends Error {},
      upsertGoogleProduct: async (tenant, product) => {
        calls.push([tenant.id, product.id]);
        if (product.id === configError) throw new GoogleMerchantConfigError("Invalid merchant credentials");
        if (product.id === googleError) throw new Error("Google rejected this product");
        afterSubmit?.(rows.find(row => row.id === product.id));
        return { name: "offer/" + product.id };
      },
    },
    "next/cache": { revalidatePath() {} },
  });
  return { ...actions, rows, requests, calls };
}

test("invalid or oversized sync input cannot default to a full catalog push", async () => {
  const { syncAllProductsToGoogle, calls, requests } = fixture();
  for (const input of [undefined, { productIds: [] }, { productIds: ["bad"] },
    { productIds: [id(11)], familyId: "bad" }, { productIds: [11, 12, 13, 14, 15, 16].map(id) }]) {
    const result = await syncAllProductsToGoogle(input);
    assert.ok(result.error);
    assert.deepEqual(result.results, []);
  }
  assert.deepEqual(requests, []);
  assert.deepEqual(calls, []);
});

test("selected sync deduplicates and preserves order, skipping missing, foreign and out-of-family IDs", async () => {
  const { syncAllProductsToGoogle, calls, requests, rows } = fixture();
  const submit = productIds => syncAllProductsToGoogle({ productIds, familyId: id(3) });
  const report = await submit([16, 14, 13, 99, 11].map(id));
  assert.deepEqual(report.results.map(r => [r.productId, r.status]), [
    [id(16), "synced"], [id(14), "skipped"], [id(13), "skipped"], [id(99), "skipped"], [id(11), "synced"],
  ]);
  assert.doesNotMatch(JSON.stringify(report), /Shirt 1[34]/);
  assert.deepEqual(calls, [[store.id, id(16)], [store.id, id(11)]]);
  assert.equal(requests.filter(r => r.method === "GET").length, 1);
  for (const { params } of requests) {
    assert.equal(params.get("store_id"), "eq." + store.id);
    assert.equal(params.get("family_id"), "eq." + id(3));
  }
  assert.deepEqual(rows.filter(row => row.google_sync_status).map(row => row.id), [id(11), id(16)]);
  assert.equal((await submit([id(15), id(15)])).results.length, 1);
  assert.equal(calls.length, 3);
});

test("a draft and a Google rejection do not prevent the next valid product from syncing", async () => {
  const { syncAllProductsToGoogle, calls, rows } = fixture({ googleError: id(11) });
  const report = await syncAllProductsToGoogle({ productIds: [12, 11, 15].map(id) });
  assert.deepEqual(report.results.map(r => r.status), ["skipped", "failed", "synced"]);
  assert.match(report.results[0].error, /draft/i);
  assert.ok(report.results[1].error);
  assert.deepEqual(calls, [[store.id, id(11)], [store.id, id(15)]]);
  assert.equal(rows[1].status, "draft");
  assert.equal(rows[0].google_sync_status, "error");
  assert.equal(rows[4].google_product_id, "offer/" + id(15));
  assert.equal(rows[4].google_sync_status, "synced");
});

test("a slow submission returns only confirmed results so the queue can resume", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { syncAllProductsToGoogle, calls } = fixture({ afterSubmit: () => { now += 6_000; } });
  const report = await syncAllProductsToGoogle({ productIds: [11, 15, 16].map(id) });
  assert.equal(report.error, undefined);
  assert.deepEqual(report.results.map(r => [r.productId, r.status]), [[id(11), "synced"]]);
  assert.deepEqual(calls, [[store.id, id(11)]]);
});

test("a store-wide Google error interrupts the group without discarding progress", async () => {
  const { syncAllProductsToGoogle, calls } = fixture({ configError: id(15) });
  const report = await syncAllProductsToGoogle({ productIds: [11, 15, 16].map(id) });
  assert.match(report.error, /credentials/);
  assert.deepEqual(report.results.map(r => [r.productId, r.status]), [[id(11), "synced"]]);
  assert.deepEqual(calls, [[store.id, id(11)], [store.id, id(15)]]);
});

test("a database error or concurrent edit cannot be reported as a persisted success", async () => {
  for (const options of [{ writeError: id(11) }, { afterSubmit: row => { row.updated_at = "2026-01-02T00:00:00Z"; } }]) {
    const { syncAllProductsToGoogle, rows, calls } = fixture(options);
    const report = await syncAllProductsToGoogle({ productIds: [id(11)] });
    assert.equal(calls.length, 1);
    assert.equal(report.results[0].status, "failed");
    assert.ok(report.results[0].error);
    assert.notEqual(rows[0].google_sync_status, "synced");
  }
});

test("store configuration blocks both row and batch sync before any product request", async () => {
  for (const currentStore of [{ ...store, id: KARIV_GLAMOUR_STORE_ID }, { ...store, google_merchant_id: null }]) {
    const { syncAllProductsToGoogle, syncProductToGoogle, requests, calls } = fixture({ currentStore });
    const report = await syncAllProductsToGoogle({ productIds: [id(11)] });
    assert.deepEqual(report.results, []);
    assert.ok(report.error);
    assert.equal((await syncProductToGoogle(id(11))).success, false);
    assert.deepEqual(requests, []);
    assert.deepEqual(calls, []);
  }
});

test("a failed catalog read returns a recoverable batch error without submitting any product", async () => {
  const { syncAllProductsToGoogle, calls } = fixture({ readError: true });
  const report = await syncAllProductsToGoogle({ productIds: [id(11)] });
  assert.ok(report.error);
  assert.deepEqual(report.results, []);
  assert.deepEqual(calls, []);
});

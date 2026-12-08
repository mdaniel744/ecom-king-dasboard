import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as selection from "../lib/bulk-product-management.ts";

const require = createRequire(import.meta.url);
const { createClient } = require("@supabase/supabase-js");
const id = number => "00000000-0000-4000-8000-" + String(number).padStart(12, "0");

function load(path, dependencies = {}) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} };
  compileFunction(outputText, ["require", "exports", "module"])(
    key => key === "zod" ? require(key) : dependencies[key] ?? {}, module.exports, module
  );
  return module.exports;
}

const karivStoreId = "7efd71bc-0287-4f40-8a2f-1de330c49522";

function fixture(getCurrentStore = async () => ({ id: id(1) }), storeId = id(1)) {
  const requests = [];
  const rows = [
    { id: id(11), store_id: storeId, family_id: id(3), status: "draft", currency: "EUR" },
    { id: id(12), store_id: storeId, family_id: id(3), status: "draft", currency: "CZK" },
    { id: id(13), store_id: storeId, family_id: id(4), status: "draft", currency: "CHF" },
    { id: id(14), store_id: id(2), family_id: id(3), status: "draft" },
  ];
  const db = createClient("https://db.example.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => {
      const { pathname, searchParams } = new URL(url);
      assert.equal(pathname, "/rest/v1/products");
      if (init.method !== "GET") assert.match(new Headers(init.headers).get("Prefer"), /count=exact/);
      const store = searchParams.get("store_id");
      const family = searchParams.get("family_id");
      const ids = searchParams.get("id").slice(4, -1).split(",");
      const matching = rows.filter(row => ids.includes(row.id) && store === "eq." + row.store_id &&
        (!family || family === "eq." + row.family_id));
      requests.push({ method: init.method, ids });
      if (init.method === "GET") return Response.json(matching.map(({ currency, status }) => ({ currency, status })));
      if (init.method === "DELETE") {
        for (const row of matching) rows.splice(rows.indexOf(row), 1);
      } else {
        assert.equal(init.method, "PATCH");
        for (const row of matching) Object.assign(row, JSON.parse(init.body));
      }
      // Simulate a database that returns just one row but an exact affected count.
      return Response.json(matching.slice(0, 1).map(({ id }) => ({ id })), {
        headers: { "Content-Range": "*/" + matching.length },
      });
    } },
  });
  const validation = load("../lib/validation.ts");
  const { manageCatalogProducts } = load("../app/dashboard/products/actions.ts", {
    "@/lib/bulk-product-management": selection,
    "@/lib/merchant-locales": { isKarivMerchantStore: store => store.id === karivStoreId },
    "@/lib/kariv-listing-pricing.mjs": { KARIV_EUR_LISTING_MESSAGE: "New Kariv listings must use EUR." },
    "@/lib/validation": validation,
    "@/lib/action-result": load("../lib/action-result.ts", { "@/lib/validation": validation }),
    "@/lib/supabase-admin": { supabaseAdmin: db },
    "@/lib/get-current-store": { getCurrentStore },
    "next/cache": { revalidatePath() {} },
  });
  return { manageCatalogProducts, rows, requests };
}

test("activation and drafting use exact selected IDs in the signed-in store", async () => {
  const { manageCatalogProducts, rows, requests } = fixture();
  const productIds = [id(11), id(11), id(13), id(14)];
  for (const operation of ["active", "draft"]) {
    const result = await manageCatalogProducts({ productIds, operation });
    assert.deepEqual(result, { success: true, data: { affectedProducts: 2 } });
    assert.deepEqual(rows.map(row => row.status), [operation, "draft", operation, "draft"]);
  }
  assert.deepEqual(requests.map(item => item.ids), [[id(11), id(13), id(14)], [id(11), id(13), id(14)]]);
});

test("Kariv activation refuses a mixed batch without writing and leaves historic active watches untouched", async () => {
  const { manageCatalogProducts, rows, requests } = fixture(async () => ({ id: karivStoreId }), karivStoreId);
  const mixed = await manageCatalogProducts({ operation: "active", productIds: [id(11), id(12)] });
  assert.equal(mixed.success, false);
  assert.match(mixed.fieldErrors.currency, /EUR/);
  assert.deepEqual(requests.map(request => request.method), ["GET"]);
  assert.equal(rows[0].status, "draft");
  rows[2].status = "active";
  const allowed = await manageCatalogProducts({ operation: "active", productIds: [id(11), id(13)] });
  assert.deepEqual(allowed, { success: true, data: { affectedProducts: 2 } });
  assert.equal(rows[2].currency, "CHF");
});

test("deleting a selected variant protects siblings, unrelated families and other stores", async () => {
  const { manageCatalogProducts, rows } = fixture();
  const input = { familyId: id(3), productIds: [id(11), id(13), id(14)], operation: "delete" };
  assert.deepEqual(await manageCatalogProducts(input), { success: true, data: { affectedProducts: 1 } });
  assert.deepEqual(rows.map(row => row.id), [id(12), id(13), id(14)]);
  assert.deepEqual(await manageCatalogProducts(input), { success: true, data: { affectedProducts: 0 } });
});

test("invalid selections and unauthenticated requests cannot change inventory", async () => {
  const { manageCatalogProducts, requests } = fixture();
  for (const input of [
    { productIds: [], operation: "draft" },
    { productIds: [id(11)], familyIds: [id(3)], operation: "delete" },
    { productIds: [id(11)], operation: "invalid" },
    { productIds: ["bad"], operation: "delete" },
    { productIds: Array.from({ length: 101 }, (_, i) => id(i)), operation: "delete" },
  ]) {
    assert.equal((await manageCatalogProducts(input)).success, false);
  }
  assert.equal(requests.length, 0);
  const unauthenticated = fixture(() => { throw Error("No current store"); });
  assert.equal((await unauthenticated.manageCatalogProducts({ productIds: [id(11)], operation: "active" })).success, false);
  assert.equal(unauthenticated.requests.length, 0);
});

test("bulk requests preserve unconfirmed selections and report only confirmed mutations", async () => {
  const ids = Array.from({ length: 230 }, (_, i) => id(i + 1));
  for (const dropConnection of [false, true]) {
    const calls = [];
    const result = await selection.manageProductSelection([...ids, ids[0]], "draft", async input => {
      calls.push(input);
      if (calls.length === 1) return { success: true, data: { affectedProducts: 96 } };
      if (dropConnection) throw new Error("Network failure");
      return { success: false, error: "Database refused the batch", fieldErrors: {} };
    });
    assert.deepEqual(calls.map(c => c.productIds.length), [100, 100]);
    assert.equal(result.affectedProducts, 96);
    assert.deepEqual(result.remainingIds, ids.slice(100));
    assert.ok(result.error);
    const retried = await selection.manageProductSelection(result.remainingIds, "draft",
      async batch => ({ success: true, data: { affectedProducts: batch.productIds.length } }));
    assert.deepEqual(retried, { affectedProducts: 130, remainingIds: [], error: null });
  }
});

test("catalog reads include all products and families when the server caps each page", async () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ id: id(i + 1) }));
  let failAfterFirst = false;
  const db = createClient("https://db.example.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url) => {
      const { pathname, searchParams } = new URL(url);
      assert.equal(searchParams.get("store_id"), "eq." + id(22));
      assert.equal(searchParams.get("order"), "id.asc");
      assert.equal(searchParams.get("family_id"), pathname.endsWith("/products") ? "eq." + id(44) : null);
      const after = searchParams.get("id")?.slice(3) ?? "";
      if (failAfterFirst && after) {
        return Response.json({ message: "read failed" }, { status: 400 });
      }
      return Response.json(rows.filter(row => row.id > after).slice(0, 2));
    } },
  });
  const { readCatalogRows } = load("../lib/catalog-queries.ts", { "@/lib/supabase-admin": { supabaseAdmin: db } });
  assert.deepEqual(await readCatalogRows("products", id(22), "*", id(44)), rows);
  assert.deepEqual(await readCatalogRows("product_families", id(22), ["id", "name"]), rows);
  failAfterFirst = true;
  await assert.rejects(readCatalogRows("products", id(22), "*", id(44)), /Could not load products/);
});

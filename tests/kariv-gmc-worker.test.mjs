import test from "node:test";
import assert from "node:assert/strict";
import { compileFunction } from "node:vm";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { KARIV_GLAMOUR_STORE_ID } from "../lib/tenant-ids.js";

function load(path, imports) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  const mod = { exports: {} };
  compileFunction(outputText, ["require", "module", "exports"])(name => {
    assert.ok(Object.hasOwn(imports, name), name);
    return imports[name];
  }, mod, mod.exports);
  return mod.exports;
}

test("dashboard category breadcrumb is tenant-scoped", async () => {
  const rows = new Map([["watch", { name: "Mechanical watches", parent_id: "parent" }], ["parent", { name: "Watches" }]]);
  const lookups = [];
  const db = { from(table) {
    assert.equal(table, "categories");
    const filters = {};
    return {
      select() { return this; }, eq(key, value) { filters[key] = value; return this; },
      async maybeSingle() {
        assert.equal(filters.store_id, KARIV_GLAMOUR_STORE_ID);
        lookups.push(filters.id);
        if (filters.id === "unreadable") return { error: new Error("category read unavailable") };
        return { data: rows.get(filters.id) };
      },
    };
  } };
  const { buildMerchantProductType } = load("../lib/merchant-product-type.ts", {
    "server-only": {}, "@/lib/supabase-admin": { supabaseAdmin: db },
  });
  assert.equal(await buildMerchantProductType(KARIV_GLAMOUR_STORE_ID, "watch"), "Watches > Mechanical watches");
  assert.deepEqual(lookups, ["watch", "parent"]);
  assert.equal(await buildMerchantProductType(KARIV_GLAMOUR_STORE_ID, null), null);
  await assert.rejects(buildMerchantProductType(KARIV_GLAMOUR_STORE_ID, "unreadable"), /category read unavailable/);
});

test("every legacy wake returns 410 with no dependencies or side effects", async () => {
  const { POST } = load("../app/api/internal/kariv-gmc/route.ts", {});
  for (const headers of [{}, { "x-kariv-gmc-secret": "previously-valid-secret" }]) {
    const response = await POST(new Request("https://dashboard.test/api/internal/kariv-gmc", { method: "POST", headers }));
    assert.equal(response.status, 410);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.match((await response.json()).message, /XML feed/);
  }
});

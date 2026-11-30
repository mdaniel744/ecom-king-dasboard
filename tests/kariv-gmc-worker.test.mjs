import test from "node:test";
import assert from "node:assert/strict";
import { compileFunction } from "node:vm";
import { readFileSync } from "node:fs";
import * as crypto from "node:crypto";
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

class InvalidProduct extends Error {}
class PartialDelete extends Error {
  deleted = 1;
  absent = 0;
}

function fixture(products, { quota = false, failRead, partialDelete, badTranslation, editDuringPush } = {}) {
  const queue = [...products.keys()].map((id, i) => ({
    product_id: id, revision: 42, lease_token: "lease-" + i, stored_input_name: "old-" + id,
  }));
  const records = { completed: [], deletes: [], pushes: [], reports: [], statuses: [], counts: 0 };
  const db = {
    async rpc(name, payload) {
      if (name === "claim_kariv_gmc_job") return { data: queue.splice(0, 1) };
      assert.equal(name, "finish_kariv_gmc_job");
      records.completed.push(payload);
      return { data: true };
    },
    from(table) {
      const predicates = {};
      let update;
      return {
        select() { return this; },
        update(value) { update = value; return this; },
        eq(column, value) { predicates[column] = value; return this; },
        async single() {
          assert.equal(table, "stores");
          assert.equal(predicates.id, KARIV_GLAMOUR_STORE_ID);
          return { data: { id: KARIV_GLAMOUR_STORE_ID } };
        },
        async maybeSingle() {
          assert.equal(table, "products");
          assert.equal(predicates.store_id, KARIV_GLAMOUR_STORE_ID);
          if (predicates.id === failRead) return { data: null, error: { message: "Inventory unreachable" } };
          return { data: products.get(predicates.id) && { ...products.get(predicates.id) } };
        },
        then(resolve) {
          assert.equal(table, "products");
          assert.equal(predicates.store_id, KARIV_GLAMOUR_STORE_ID);
          // Reflect the conditional write in the real PostgREST request.
          if (products.get(predicates.id)?.updated_at === predicates.updated_at) records.statuses.push(update);
          return resolve({ error: null });
        },
      };
    },
  };
  const gmc = {
    GoogleMerchantValidationError: InvalidProduct,
    KarivGoogleDeleteError: PartialDelete,
    async deleteKarivGoogleOffers(store, id, saved) {
      assert.equal(store.id, KARIV_GLAMOUR_STORE_ID);
      records.deletes.push([id, saved]);
      if (id === partialDelete) throw new PartialDelete("Google unavailable after canonical deletion");
      return id === "absent" ? { deleted: 0, absent: 2 } : { deleted: 2, absent: 0 };
    },
    async upsertGoogleProduct(store, product, productType) {
      assert.equal(store.id, KARIV_GLAMOUR_STORE_ID);
      assert.equal(productType, "Watches > Mechanical");
      if (product.id === badTranslation) throw new InvalidProduct("Missing de translation.");
      records.pushes.push(product.id);
      if (editDuringPush) products.get(product.id).updated_at = "revision-b";
      return { name: "de~DE~" + product.id };
    },
  };
  const worker = load("../lib/kariv-gmc-worker.ts", {
    "server-only": {}, "@/lib/supabase-admin": { supabaseAdmin: db },
    "@/lib/tenant-ids": { KARIV_GLAMOUR_STORE_ID },
    "@/lib/kariv-gmc-policy": { isKarivEligible: p => p.status === "active" && p.stock_quantity > 0 },
    "@/lib/merchant-product-type": { async buildMerchantProductType(storeId) {
      assert.equal(storeId, KARIV_GLAMOUR_STORE_ID);
      return "Watches > Mechanical";
    } },
    "@/lib/kariv-gmc-guard": {
      async readKarivGmcQuota(client) {
        assert.equal(client, db);
        records.counts++;
        return { generated: quota ? 10001 : 1, threshold: 10000, exceeded: quota };
      },
      logKarivGmcRun(input) { records.reports.push(input); },
    },
    "@/lib/google-merchant": gmc,
  });
  return { run: worker.runKarivGmcWorker, ...records, records };
}

const active = id => [id, { id, status: "active", stock_quantity: 1, updated_at: "revision-a" }];

test("worker and dashboard use the same tenant-scoped category breadcrumb", async () => {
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

test("worker rereads hard-deleted, sold and active offers and reports confirmed Google outcomes", async () => {
  const f = fixture(new Map([["deleted", null], ["absent", null],
    ["sold", { ...active("sold")[1], stock_quantity: 0 }], active("restocked")]));
  const counts = await f.run();
  assert.deepEqual(f.deletes, [["deleted", "old-deleted"], ["absent", "old-absent"], ["sold", "old-sold"]]);
  assert.deepEqual(f.pushes, ["restocked"]);
  assert.deepEqual(counts, { deleted: 4, synced: 1, skipped: 1, failed: 0, deferred: 0, missing: 2 });
  assert.equal(f.records.counts, 1);
  assert.equal(f.reports[0].deleted, 4);
  assert.deepEqual(f.completed.map(a => a.p_error), [null, null, null, null]);
  assert.equal(f.completed[0].p_revision, 42);
  assert.equal(f.completed[0].p_lease_token, "lease-0");
});

test("threshold leaves active work queued while stale English/German offers still get removed", async () => {
  const f = fixture(new Map([active("active"), ["deleted", null]]), { quota: true });
  const counts = await f.run();
  assert.deepEqual(f.pushes, []);
  assert.equal(counts.deferred, 1);
  assert.equal(counts.deleted, 2);
  assert.match(f.completed[0].p_error, /10001.*10000/);
  assert.equal(f.completed[1].p_error, null);
});

test("database read errors cannot become deletions; a partial remote deletion is counted and retried", async () => {
  const f = fixture(new Map([["unreadable", null], ["partial", null]]),
    { failRead: "unreadable", partialDelete: "partial" });
  const counts = await f.run();
  assert.deepEqual(f.deletes.map(row => row[0]), ["partial"]);
  assert.equal(counts.failed, 2);
  assert.equal(counts.deleted, 1);
  assert.match(f.completed[0].p_error, /Inventory unreachable/);
  assert.match(f.completed[1].p_error, /Google unavailable/);
});

test("missing German copy is skipped; an edit during an upsert keeps ownership of its dashboard status", async () => {
  const f = fixture(new Map([active("incomplete"), active("edited")]),
    { badTranslation: "incomplete", editDuringPush: true });
  const counts = await f.run();
  assert.equal(counts.skipped, 1);
  assert.equal(counts.synced, 1);
  assert.deepEqual(f.pushes, ["edited"]);
  assert.deepEqual(f.statuses, [{ google_sync_status: "error", google_sync_error: "Missing de translation." }]);
  assert.deepEqual(f.completed.map(a => a.p_error), [null, null]);
});

test("only the authorized wake request runs the worker and caller input cannot choose another store", async () => {
  let runs = 0;
  const { POST } = load("../app/api/internal/kariv-gmc/route.ts", {
    "node:crypto": crypto,
    "@/lib/kariv-gmc-worker": { async runKarivGmcWorker() { runs++; return { synced: 0 }; } },
  });
  const makeRequest = token => new Request("https://dashboard.example/api/internal/kariv-gmc", {
    method: "POST", headers: token ? { "x-kariv-gmc-secret": token } : {}, body: '{"storeId":"another-store"}',
  });
  const previous = process.env.KARIV_GMC_WEBHOOK_SECRET;
  try {
    delete process.env.KARIV_GMC_WEBHOOK_SECRET;
    assert.equal((await POST(makeRequest("secret"))).status, 401);
    process.env.KARIV_GMC_WEBHOOK_SECRET = "secret";
    assert.equal((await POST(makeRequest(null))).status, 401);
    assert.equal((await POST(makeRequest("broken"))).status, 401);
    assert.equal(runs, 0);
    assert.equal((await POST(makeRequest("secret"))).status, 200);
    assert.equal(runs, 1);
  } finally {
    if (previous === undefined) delete process.env.KARIV_GMC_WEBHOOK_SECRET;
    else process.env.KARIV_GMC_WEBHOOK_SECRET = previous;
  }
});

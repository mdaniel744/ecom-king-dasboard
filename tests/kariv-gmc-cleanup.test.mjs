import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { cleanupReason, listAllPages, reconcile } from "../scripts/sync-gmc-cleanup.ts";
import { KARIV_GLAMOUR_STORE_ID } from "../lib/tenant-ids.js";

const id = "92a0884d-02aa-4bec-84dd-ac19cac41e28";
const source = "accounts/123/dataSources/1234", scope = { source, exclusive: true };
const watch = { id, store_id: KARIV_GLAMOUR_STORE_ID, status: "active", stock_quantity: 1, attributes: {} };
const sold = { ...watch, attributes: { Availability: "Sold" } };
const remote = (locale = "de", market = "DE") => ({
  name: `accounts/123/products/${locale}~${market}~${id}`, dataSource: source, offerId: id,
  contentLanguage: locale, feedLabel: market, productAttributes: { link: "https://24kariv.com/de/product/dial" },
});
function fixture(rows, options = {}) {
  const deletes = [], queued = [], messages = [];
  const rowMap = new Map(rows.map(row => [row.id, row]));
  const io = {
    readOwners: async ids => rows.filter(row => ids.includes(row.id)).map(({ id, store_id }) => ({ id, store_id })),
    readItem: async item => item, readWatch: async offerId => rowMap.get(offerId),
    remove: async item => { deletes.push(item); return "deleted"; }, requeue: async id => { queued.push(id); },
    log: event => messages.push(event), ...options,
  };
  return { io, rowMap, deletes, queued, messages };
}
const apply = { apply: true, maxDeletes: 100 };

test("keeps only the active German/Germany tuple and refuses unverified local or foreign inputs", () => {
  assert.equal(cleanupReason(remote(), watch, scope), "keep");
  assert.equal(cleanupReason(remote("en"), watch, scope), "obsolete-target");
  assert.equal(cleanupReason(remote("cs", "CZ"), watch, scope), "obsolete-target");
  assert.equal(cleanupReason(remote(), undefined, scope), "orphan");
  assert.equal(cleanupReason(remote(), sold, scope), "inactive");
  assert.equal(cleanupReason(remote(), { ...watch, store_id: "foreign" }, scope), "other-store");
  assert.equal(cleanupReason(remote(), undefined, { ...scope, exclusive: false }), "shared-source");
  assert.equal(cleanupReason({ ...remote(), dataSource: "accounts/123/dataSources/xml" }, sold, scope), "other-source");
  for (const fields of [
    { offerId: "sku" }, { legacyLocal: true }, { productAttributes: {} },
    { productAttributes: { link: "https://24kariv.com.foreign.test/product/dial" } },
  ]) assert.equal(cleanupReason({ ...remote(), ...fields }, undefined, scope), "unproven-ownership");
});

test("follows Google page tokens including empty pages; incomplete pages and token loops abort", async () => {
  const pages = [{ items: [1], nextPageToken: "A" }, { items: [], nextPageToken: "B" }, { items: [2] }];
  const seen = [];
  const result = await listAllPages(async token => { seen.push(token); return pages.shift(); });
  assert.deepEqual(result, [1, 2]);
  assert.deepEqual(seen, [undefined, "A", "B"]);
  await assert.rejects(listAllPages(async () => ({ items: [], nextPageToken: "repeat" })), /pagination/);
  await assert.rejects(listAllPages(async () => ({})), /Incomplete/);
});

test("dry-run and delete ceiling perform no mutations; duplicate processed rows fail before applying", async () => {
  const { rowMap, io, deletes } = fixture([watch], { readItem: () => { throw new Error("no per-item calls on dry-run"); } });
  const bulk = [remote("en"), remote(), remote("cs", "CZ")];
  const summary = await reconcile(bulk, rowMap, scope, { ...apply, apply: false }, io);
  assert.deepEqual([summary.remote, summary.skipped, summary.planned, summary.deleted, summary.failed], [3, 1, 2, 0, 0]);
  await assert.rejects(reconcile(bulk, rowMap, scope, { ...apply, maxDeletes: 1 }, io), /Refusing/);
  await assert.rejects(reconcile([bulk[0], bulk[0]], rowMap, scope, apply, io), /duplicate/);
  assert.equal(deletes.length, 0);
});

test("checks both source and current Supabase record before deleting, including cross-tenant and republished watches", async () => {
  for (const fields of [
    { readWatch: async () => watch },
    { readWatch: async () => ({ ...sold, store_id: "foreign" }) },
    { readItem: async item => ({ ...item, dataSource: "different source" }) },
  ]) {
    const { rowMap, io, deletes } = fixture([sold], fields);
    const result = await reconcile([remote()], rowMap, scope, apply, io);
    assert.deepEqual([result.skipped, result.deleted, result.failed, deletes.length], [1, 0, 0, 0]);
  }
});

test("dry-run and apply both omit a foreign UUID absent from the Kariv snapshot, checking ownership only once per UUID", async () => {
  for (const mode of [false, true]) {
    const checked = [];
    const { io, rowMap, deletes, messages } = fixture([], {
      readOwners: async ids => { checked.push(ids); return [{ id, store_id: "another-tenant" }]; },
      readItem: async () => { throw new Error("No Google request for other-store products"); },
    });
    const result = await reconcile([remote(), remote("en")], rowMap, scope, { ...apply, apply: mode }, io);
    assert.deepEqual(checked, [[id]]);
    assert.deepEqual([result.planned, result.skipped, result.failed, deletes.length], [0, 2, 0, 0]);
    assert.ok(messages.every(event => event.action === "skip" && event.reason === "other-store"));
    assert.ok(!JSON.stringify(messages).includes("another-tenant"));
    await assert.rejects(reconcile([remote()], rowMap, scope, apply, {
      ...io, readOwners: async () => { throw Error("Incomplete lookup"); },
    }), /Incomplete lookup/);
    await assert.rejects(reconcile([remote()], rowMap, scope, apply, {
      ...io, readOwners: async () => [{ id, store_id: KARIV_GLAMOUR_STORE_ID }],
    }), /inventory changed/);
  }
});

test("retires noncanonical targets for active watches, reconciles absent products, and reports failed deletes", async () => {
  const { rowMap, io, deletes, queued } = fixture([watch]);
  const result = await reconcile([remote("en"), remote("cs", "CZ"), remote()], rowMap, scope, apply, io);
  assert.deepEqual([result.deleted, result.skipped, deletes.length, queued.length], [2, 1, 2, 0]);
  const gone = await reconcile([remote("en")], rowMap, scope, apply, { ...io, remove: async () => "absent" });
  assert.deepEqual([gone.deleted, gone.alreadyAbsent, gone.failed], [0, 1, 0]);
  const failed = await reconcile([remote("en")], rowMap, scope, apply, {
    ...io, remove: async () => { throw Error("Permission denied"); },
  });
  assert.deepEqual([failed.deleted, failed.alreadyAbsent, failed.failed], [0, 0, 1]);
});

test("requeues the canonical input if a watch reactivates during the Google delete", async () => {
  const revisions = [sold, watch];
  const { rowMap, io, queued } = fixture([sold], { readWatch: async () => revisions.shift() });
  const result = await reconcile([remote()], rowMap, scope, apply, io);
  assert.deepEqual([result.deleted, result.requeued, result.failed], [1, 1, 0]);
  assert.deepEqual(queued, [id]);
});

test("deletion addresses the encoded resource and its exact source; only a missing product is idempotent", async () => {
  const sourceFile = readFileSync(new URL("../lib/merchant-api-client.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(sourceFile, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const calls = [], statuses = [];
  class JWT {
    async request(input) {
      calls.push(input);
      const status = statuses.shift() || 200;
      if (status !== 200) throw Object.assign(Error(String(status)), { response: { status } });
      return { data: {} };
    }
  }
  const mod = { exports: {} };
  compileFunction(compiled, ["exports", "require", "process"])(mod.exports, key => {
    assert.equal(key, "google-auth-library"); return { JWT };
  }, { env: { GOOGLE_MERCHANT_SERVICE_ACCOUNT_KEY: JSON.stringify({ client_email: "fixture", private_key: "fixture" }) } });
  const { deleteMerchantInput } = mod.exports;
  const identity = { ...remote(), offerId: "sku~/3" };
  assert.equal(await deleteMerchantInput("123", source, identity), "deleted");
  assert.equal(calls[0].method, "DELETE");
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get("dataSource"), source);
  assert.equal(Buffer.from(url.pathname.split("/").at(-1), "base64url").toString(), "de~DE~sku~/3");
  statuses.push(404, 200);
  assert.equal(await deleteMerchantInput("123", source, identity), "absent");
  assert.match(calls.at(-1).url, /datasources\/v1\/accounts\/123\/dataSources\/1234$/);
  for (const status of [403, 429, 500]) {
    statuses.push(status);
    await assert.rejects(deleteMerchantInput("123", source, identity), new RegExp(String(status)));
  }
  statuses.push(404, 404);
  await assert.rejects(deleteMerchantInput("123", source, identity), /404/);
  await assert.rejects(deleteMerchantInput("999", source, identity), /Invalid Merchant account/);
});

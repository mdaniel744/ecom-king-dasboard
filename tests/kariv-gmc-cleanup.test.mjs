import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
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

test("audit reports legacy inputs and scopes potential orphans across tenants", async () => {
  const name = "accounts/123/products/";
  const missing = "a2a0884d-02aa-4bec-84dd-ac19cac41e29";
  const records = [];
  const checked = [];
  const io = {
    readOwners: async ids => { checked.push(...ids); return [{ id: missing, store_id: "foreign" }]; },
    log: row => records.push(row),
  };
  const remoteItems = [
    remote("en"), remote(), { ...remote(), name: name + "foreign", offerId: missing },
    { ...remote(), name: name + "file", dataSource: "accounts/123/dataSources/file" },
  ];
  const inventory = new Map([[id, watch]]);
  const counts = await reconcile(remoteItems, inventory, scope, io);
  assert.deepEqual(checked, [missing]);
  assert.deepEqual(counts, { mode: "audit", remote: 4, synced: 0, skipped: 3, needsReview: 1, deleted: 0 });
  assert.deepEqual(records.map(row => row.reason), ["obsolete-target", "other-store", "other-source"]);
  await assert.rejects(reconcile([remote(), remote()], inventory, scope, io), /duplicate/);
});

test("retired apply switch exits before credentials and before any writes", () => {
  const cli = fileURLToPath(new URL("../scripts/sync-gmc-cleanup.ts", import.meta.url));
  for (const args of [["--apply"], ["--max-deletes=2"], ["--apply", "--help"]]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /read-only/);
  }
});

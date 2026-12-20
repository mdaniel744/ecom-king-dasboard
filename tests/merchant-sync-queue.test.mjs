import assert from "node:assert/strict";
import test from "node:test";
import { syncMerchantSelection } from "../lib/merchant-sync-queue.ts";

const synced = productId => ({ productId, name: productId, status: "synced" });
const report = results => ({ kind: "processed", results });

test("sync all processes a catalog larger than 200 once, sequentially, in groups of at most five", async () => {
  const catalog = Array.from({ length: 263 }, (_, i) => "item-" + i);
  const calls = [];
  let busy = false;
  let last;
  const result = await syncMerchantSelection([...catalog, catalog[1]], async ids => {
    assert.equal(busy, false);
    busy = true;
    calls.push(ids);
    await Promise.resolve();
    busy = false;
    return report(ids.map(synced));
  }, new AbortController().signal, progress => { last = progress; });
  assert.equal(result.error, undefined);
  assert.deepEqual(result.retryIds, []);
  assert.deepEqual(calls.flat(), catalog);
  assert.ok(calls.every(batch => batch.length > 0 && batch.length <= 5));
  assert.equal(last.total, 263);
  assert.equal(last.synced, 263);
});

test("a slow group resumes at the first unconfirmed item; retry excludes successes and skips", async () => {
  const calls = [];
  const updates = [];
  const result = await syncMerchantSelection(["a", "b", "c", "d", "e", "f"], async ids => {
    calls.push(ids);
    if (calls.length === 1) return report([synced("a"), { ...synced("b"), status: "skipped" }]);
    return { ...report([{ ...synced("c"), status: "failed" }, synced("d")]), error: "Connection lost" };
  }, new AbortController().signal, progress => updates.push(progress));
  assert.deepEqual(calls, [["a", "b", "c", "d", "e"], ["c", "d", "e", "f"]]);
  assert.deepEqual(result, { error: "Connection lost", retryIds: ["c", "e", "f"] });
  assert.equal(updates[0].issues.length, 1);
  assert.equal(updates[1].issues.length, 2);
  assert.equal(updates[1].synced, 2);
  assert.equal(updates[1].failed, 1);
  assert.equal(updates[1].skipped, 1);
});

test("empty, invalid and out-of-order replies stop safely without discarding any pending items", async () => {
  for (const rows of [[], [synced("b")], [synced("a"), synced("x")], [{ ...synced("a"), status: "unknown" }]]) {
    const result = await syncMerchantSelection(["a", "b"], async () => report(rows),
      new AbortController().signal, () => {});
    assert.match(result.error, /could not be confirmed/);
    assert.deepEqual(result.retryIds, ["a", "b"]);
  }
});

test("stop keeps the in-flight group's results and leaves unsent items for retry", async () => {
  const stop = new AbortController();
  const result = await syncMerchantSelection(["a", "b", "c", "d", "e", "f"], async ids => {
    stop.abort();
    return report(ids.map(synced));
  }, stop.signal, () => {});
  assert.deepEqual(result.retryIds, ["f"]);
});

import assert from "node:assert/strict";
import test from "node:test";
import { karivGmcQuotaThreshold, readKarivGmcQuota } from "../lib/kariv-gmc-guard.ts";
import { queueKarivReconciliation } from "../lib/kariv-gmc-queue.ts";

test("capacity preflight counts each eligible German offer once and alerts only above the configured ceiling", async (t) => {
  const previous = process.env.GMC_QUOTA_THRESHOLD;
  t.after(() => {
    if (previous === undefined) delete process.env.GMC_QUOTA_THRESHOLD;
    else process.env.GMC_QUOTA_THRESHOLD = previous;
  });
  delete process.env.GMC_QUOTA_THRESHOLD;
  assert.equal(karivGmcQuotaThreshold(), 10_000);
  for (const bad of ["", "0", "500.5", "-1", "10k", "1e4", "9007199254740992"]) {
    assert.throws(() => karivGmcQuotaThreshold(bad));
  }
  process.env.GMC_QUOTA_THRESHOLD = "50";
  const alerts = t.mock.method(console, "error", () => {});
  const count = (data, error = null) => readKarivGmcQuota({ rpc: async (name) => {
    assert.equal(name, "kariv_gmc_eligible_count");
    return { data, error };
  } });
  assert.deepEqual(await count("50"), { generated: 50, threshold: 50, exceeded: false });
  assert.equal((await count(51)).exceeded, true);
  assert.deepEqual(JSON.parse(alerts.mock.calls[0].arguments[0]), {
    event: "kariv_gmc_quota_exceeded", severity: "alert", generated: 51, threshold: 50,
  });
  assert.equal(alerts.mock.callCount(), 1);
  await assert.rejects(count(null, { message: "unavailable" }), /unavailable/);
  await assert.rejects(count(null), /valid Kariv inventory count/);
});

test("bulk sync enqueues every page and reports scheduling separately from successful Google writes", async (t) => {
  let calls = 0;
  const logs = t.mock.method(console, "log", () => {});
  const result = await queueKarivReconciliation({ rpc: async (name, params) => {
    assert.equal(name, "enqueue_kariv_gmc_page");
    assert.equal(params.p_limit, 250);
    assert.equal(params.p_after, calls === 0 ? null : "next-uuid");
    calls++;
    return { data: calls === 1 ? { queued_count: 250, last_id: "next-uuid" } : { queued_count: 3, last_id: null } };
  } });
  assert.equal(result.error, undefined);
  assert.equal(result.queued, 253);
  assert.deepEqual(JSON.parse(logs.mock.calls[0].arguments[0]), {
    event: "kariv_gmc_run", run: "bulk", queued: 253, synced: 0, deleted: 0, skipped: 0, failed: 0,
  });
});

test("a failed page preserves the accepted count and reports the error; individual scheduling uses the tenant-checked RPC", async (t) => {
  t.mock.method(console, "log", () => {});
  const partial = await queueKarivReconciliation({ rpc: async (_name, { p_after }) => p_after === null
    ? { data: { queued_count: 250, last_id: "next" } }
    : { error: { message: "Database connection lost" } },
  });
  assert.deepEqual(partial, { queued: 250, error: "Database connection lost" });
  const single = await queueKarivReconciliation({ rpc: async (name, args) => {
    assert.equal(name, "enqueue_kariv_gmc_products");
    assert.deepEqual(args, { p_product_ids: ["watch"] });
    return { data: 1, error: null };
  } }, "watch");
  assert.equal(single.queued, 1);
  const missing = await queueKarivReconciliation({ rpc: async () => ({ error: { message: "Watch does not belong to Kariv" } }) }, "foreign");
  assert.equal(missing.queued, 0);
  assert.match(missing.error, /does not belong/);
});

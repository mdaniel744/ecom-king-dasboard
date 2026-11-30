import assert from "node:assert/strict";
import test from "node:test";
import { karivGmcQuotaThreshold } from "../lib/kariv-gmc-guard.ts";

test("offer quota threshold defaults to 10,000 and accepts only positive whole numbers", t => {
  const previous = process.env.GMC_QUOTA_THRESHOLD;
  t.after(() => {
    if (previous === undefined) delete process.env.GMC_QUOTA_THRESHOLD;
    else process.env.GMC_QUOTA_THRESHOLD = previous;
  });
  delete process.env.GMC_QUOTA_THRESHOLD;
  assert.equal(karivGmcQuotaThreshold(), 10_000);
  process.env.GMC_QUOTA_THRESHOLD = "50";
  assert.equal(karivGmcQuotaThreshold(), 50);
  for (const bad of ["", "0", "500.5", "-1", "10k", "1e4", "9007199254740992"]) {
    assert.throws(() => karivGmcQuotaThreshold(bad));
  }
});

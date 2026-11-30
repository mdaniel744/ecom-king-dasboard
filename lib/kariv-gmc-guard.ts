import type { SupabaseClient } from "@supabase/supabase-js";

export function karivGmcQuotaThreshold(value = process.env.GMC_QUOTA_THRESHOLD): number {
  if (value === undefined) return 10_000;
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error("GMC_QUOTA_THRESHOLD must be a positive whole number.");
  }
  return Number(value);
}

/** One qualifying Kariv watch generates one German primary product input. */
export async function readKarivGmcQuota(db: Pick<SupabaseClient, "rpc">) {
  const threshold = karivGmcQuotaThreshold();
  const { data, error } = await db.rpc("kariv_gmc_eligible_count");
  if (error) throw new Error(`Cannot count eligible Kariv watches: ${error.message}`);
  if (data == null || !/^\d+$/.test(String(data)) || !Number.isSafeInteger(Number(data))) {
    throw new Error("No valid Kariv inventory count was returned.");
  }
  const generated = Number(data);
  const exceeded = generated > threshold;
  if (exceeded) {
    console.error(JSON.stringify({ event: "kariv_gmc_quota_exceeded", severity: "alert", generated, threshold }));
  }
  return { generated, threshold, exceeded };
}

export function logKarivGmcRun(metrics: {
  run: "worker" | "manual" | "bulk" | "cleanup";
  synced: number;
  skipped: number;
  deleted: number;
  failed: number;
  queued?: number;
  deferred?: number;
  missing?: number;
  generated?: number;
  threshold?: number;
  queueError?: string;
}) {
  console.log(JSON.stringify({ event: "kariv_gmc_run", ...metrics }));
}

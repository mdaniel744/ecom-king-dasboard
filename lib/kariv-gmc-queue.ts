import type { SupabaseClient } from "@supabase/supabase-js";
import { logKarivGmcRun } from "./kariv-gmc-guard.ts";

const PAGE_SIZE = 250;
type QueuePage = { queued_count: number; last_id: string | null };

/** The database owns the tenant boundary, transaction and worker wakeup for each page. */
export async function queueKarivReconciliation(db: Pick<SupabaseClient, "rpc">, productId?: string) {
  let queued = 0;
  let queueError: string | undefined;
  try {
    if (productId) {
      const { data, error } = await db.rpc("enqueue_kariv_gmc_products", { p_product_ids: [productId] });
      if (error) throw new Error(error.message);
      if (data !== 1) throw new Error("This Kariv watch could not be queued.");
      queued = 1;
    } else {
      let afterId: string | null = null;
      do {
        const { data, error }: { data: QueuePage | null; error: { message: string } | null } =
          await db.rpc("enqueue_kariv_gmc_page", { p_after: afterId, p_limit: PAGE_SIZE });
        if (error) throw new Error(error.message);
        if (!data || !Number.isInteger(data.queued_count) || data.queued_count < 0 || data.queued_count > PAGE_SIZE ||
          (data.last_id !== null && (typeof data.last_id !== "string" || !data.last_id ||
            (afterId !== null && data.last_id <= afterId)))) {
          throw new Error("The Merchant queue returned an invalid page.");
        }
        queued += data.queued_count;
        afterId = data.last_id;
      } while (afterId !== null);
    }
  } catch (err) {
    queueError = err instanceof Error ? err.message : "The Merchant queue is unavailable.";
  }
  logKarivGmcRun({ run: productId ? "manual" : "bulk", queued, synced: 0, deleted: 0, skipped: 0, failed: 0, queueError });
  return { queued, error: queueError };
}

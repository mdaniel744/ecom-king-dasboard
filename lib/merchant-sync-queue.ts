// A product can require several market/language submissions. Never put a
// whole catalog into one Server Action or fan out across the shared account.
export const MERCHANT_SYNC_BATCH_SIZE = 5;

export type MerchantSyncInput = { productIds: string[]; familyId?: string };
export type BulkSyncResult = {
  productId: string;
  name: string;
  status: "synced" | "skipped" | "failed";
  error?: string;
};
export type BulkSyncReport = { kind: "processed"; results: BulkSyncResult[]; error?: string };

export type SyncProgress = {
  total: number;
  synced: number;
  skipped: number;
  failed: number;
  issues: BulkSyncResult[];
};

export function initialProgress(total: number): SyncProgress {
  return { total, synced: 0, skipped: 0, failed: 0, issues: [] };
}

export async function syncMerchantSelection(
  productIds: readonly string[],
  submit: (ids: string[]) => Promise<BulkSyncReport>,
  signal: AbortSignal,
  onProgress: (progress: SyncProgress) => void,
) {
  const ids = [...new Set(productIds)];
  const retryIds: string[] = [];
  const progress = initialProgress(ids.length);
  let offset = 0;
  let error: string | undefined;

  while (offset < ids.length && !signal.aborted) {
    const batch = ids.slice(offset, offset + MERCHANT_SYNC_BATCH_SIZE);
    try {
      const report = await submit(batch);
      const rows = report.results;
      // Slow batches may return a shorter, confirmed prefix. Never advance
      // past a missing result or accept results for the wrong selection.
      if (rows.length > batch.length || rows.some((row, index) =>
        row.productId !== batch[index] || !["synced", "skipped", "failed"].includes(row.status)
      ) || (!rows.length && !report.error)) {
        throw new Error("Unexpected sync response");
      }
      for (const row of rows) {
        progress[row.status]++;
        if (row.status === "failed") retryIds.push(row.productId);
        if (row.status !== "synced" && progress.issues.length < 100) progress.issues.push(row);
      }
      offset += rows.length;
      onProgress({ ...progress, issues: [...progress.issues] });
      if (report.error) {
        error = report.error;
        break;
      }
    } catch {
      error = "The last group could not be confirmed. Check your connection and retry the remaining products.";
      break;
    }
  }
  return { error, retryIds: retryIds.concat(ids.slice(offset)) };
}

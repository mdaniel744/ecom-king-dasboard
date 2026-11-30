import "server-only";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { KARIV_GLAMOUR_STORE_ID } from "@/lib/tenant-ids";
import { isKarivEligible } from "@/lib/kariv-gmc-policy";
import { buildMerchantProductType } from "@/lib/merchant-product-type";
import { logKarivGmcRun, readKarivGmcQuota } from "@/lib/kariv-gmc-guard";
import { deleteKarivGoogleOffers, GoogleMerchantValidationError, KarivGoogleDeleteError, upsertGoogleProduct } from "@/lib/google-merchant";
import type { Product, Store } from "@/lib/types";

type Job = {
  product_id: string;
  revision: number;
  lease_token: string;
  stored_input_name: string | null;
};

type StatusUpdate = Pick<Product, "google_sync_status" | "google_sync_error"> & {
  google_product_id?: string | null;
};

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) return String(error.message);
  return "Merchant sync failed.";
}

async function recordStatus(product: Product, values: StatusUpdate) {
  // An edit made while Google was processing this request owns the next sync.
  const { error } = await supabaseAdmin.from("products").update(values)
    .eq("store_id", KARIV_GLAMOUR_STORE_ID).eq("id", product.id).eq("updated_at", product.updated_at);
  if (error) throw error;
}

async function finish(job: Job, error: string | null) {
  const result = await supabaseAdmin.rpc("finish_kariv_gmc_job", {
    p_product_id: job.product_id,
    p_revision: job.revision,
    p_lease_token: job.lease_token,
    p_error: error?.slice(0, 1000) ?? null,
  });
  if (result.error) throw result.error;
  if (result.data !== true) throw new Error("Merchant job lease expired before acknowledgement.");
}

export async function runKarivGmcWorker() {
  const counts = { synced: 0, skipped: 0, deleted: 0, missing: 0, deferred: 0, failed: 0 };
  let quota: Awaited<ReturnType<typeof readKarivGmcQuota>> | undefined;
  let store: Store | undefined;
  let queueError: string | undefined;
  // Bound one HTTP invocation. Each claim is made immediately before service,
  // so queued items cannot expire while waiting for another item's Google calls.
  // Leave time for the final offer's three possible deletes and source checks
  // (each Google request has a 25-second timeout) before the route expires.
  const deadline = Date.now() + 120_000;
  try {
    for (let processed = 0; processed < 25 && Date.now() < deadline; processed++) {
      const claim = await supabaseAdmin.rpc("claim_kariv_gmc_job");
      if (claim.error) throw claim.error;
      const job: Job | undefined = claim.data?.[0];
      if (!job) break;

      let retry: string | null = null;
      try {
        if (!store) {
          const row = await supabaseAdmin.from("stores").select("*").eq("id", KARIV_GLAMOUR_STORE_ID).single();
          if (row.error || !row.data) throw row.error ?? new Error("Kariv store is missing.");
          store = row.data as Store;
        }
        // A confirmed empty lookup means hard deletion. A database error must
        // never authorize removal from Google.
        const row = await supabaseAdmin.from("products").select("*")
          .eq("store_id", KARIV_GLAMOUR_STORE_ID).eq("id", job.product_id).maybeSingle();
        if (row.error) throw row.error;
        const product = row.data as Product | null;

        if (!product || !isKarivEligible(product)) {
          const result = await deleteKarivGoogleOffers(store, job.product_id, job.stored_input_name ?? product?.google_product_id);
          counts.deleted += result.deleted;
          counts.missing += result.absent;
          if (!result.deleted) counts.skipped++;
          if (product) await recordStatus(product, { google_sync_status: "not_synced", google_product_id: null, google_sync_error: null });
        } else {
          quota = await readKarivGmcQuota(supabaseAdmin);
          if (quota.exceeded) {
            counts.deferred++;
            retry = `Kariv Merchant count ${quota.generated} exceeds threshold ${quota.threshold}.`;
          } else {
            try {
              const productType = await buildMerchantProductType(store.id, product.category_id);
              const result = await upsertGoogleProduct(store, product, productType);
              counts.synced++;
              await recordStatus(product, { google_sync_status: "synced", google_product_id: result.name, google_sync_error: null });
            } catch (error) {
              if (!(error instanceof GoogleMerchantValidationError)) throw error;
              // Missing German copy and other local validation issues need a
              // content change. The translation/product trigger requeues it.
              counts.skipped++;
              await recordStatus(product, { google_sync_status: "error", google_sync_error: error.message });
            }
          }
        }
      } catch (error) {
        if (error instanceof KarivGoogleDeleteError) {
          counts.deleted += error.deleted;
          counts.missing += error.absent;
        }
        retry = errorMessage(error);
        counts.failed++;
        console.error("Kariv Merchant job will retry", { productId: job.product_id, error: retry });
      }
      // The database releases this lease, retains a newer revision if an
      // edit arrived during processing and backs off transient errors.
      await finish(job, retry);
    }
    return counts;
  } catch (error) {
    queueError = errorMessage(error);
    throw error;
  } finally {
    logKarivGmcRun({ run: "worker", ...counts, generated: quota?.generated, threshold: quota?.threshold, queueError });
  }
}

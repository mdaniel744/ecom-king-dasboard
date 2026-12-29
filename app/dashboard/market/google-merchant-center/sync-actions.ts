"use server";

import { z } from "zod";
import { ok, type ActionResult } from "@/lib/action-result";
import { getCurrentStore } from "@/lib/get-current-store";
import { loadKarivFeedInventory } from "@/lib/kariv-feed-inventory";
import { karivGmcQuotaThreshold } from "@/lib/kariv-gmc-guard";
import { karivEligibilityIssue } from "@/lib/kariv-gmc-policy";
import { karivMerchantInput } from "@/lib/kariv-merchant-input";
import { KarivMerchantRemoteError, readKarivProducts, sendKarivInput } from "@/lib/kariv-merchant-remote";
import { loadKarivRows } from "@/lib/kariv-public-inventory";
import { getMerchantAuthClient } from "@/lib/merchant-api-client";
import { getMerchantFeedMarkets, isKarivMerchantStore } from "@/lib/merchant-locales";
import { MERCHANT_SYNC_BATCH_SIZE, type BulkSyncReport } from "@/lib/merchant-sync-queue";
import { loadMerchantTranslationRows } from "@/lib/merchant-translations";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { ValidationError } from "@/lib/validation";
import { checkKarivMerchantSource } from "./source-actions";

type Inventory = Awaited<ReturnType<typeof loadKarivFeedInventory>>;
export type KarivSyncReview = {
  active: number;
  readyIds: string[];
  processed: number;
  matched: number;
  conflicts: number;
  paused: boolean;
  reasons: Record<string, number>;
  unavailable: { id: string; name: string; reason: string }[];
};

function safeError(error: unknown) {
  if (error instanceof KarivMerchantRemoteError || error instanceof ValidationError) return error.message;
  return "ECOM could not verify the full watch inventory or Google account. Refresh the product check and try again.";
}

// Both preview and every write batch authenticate independently. The submitted IDs
// are a stale-tab guard only. Google requests always use the stored account.
async function snapshot(form: FormData) {
  const store = await getCurrentStore();
  const account = store.google_merchant_id;
  const sourceId = store.google_merchant_datasource_id;
  if (!isKarivMerchantStore(store) || !account || !sourceId || store.id !== form.get("store_id") ||
      account !== form.get("google_merchant_id") || sourceId !== form.get("google_merchant_datasource_id")) {
    throw new ValidationError("Refresh the page and confirm the saved 24Kariv API settings.");
  }
  if (!getMerchantFeedMarkets(store).includes("DE")) {
    throw new ValidationError("Enable Germany in Delivery Markets before syncing.");
  }
  const checked = await checkKarivMerchantSource(form);
  if (!checked.success) throw new ValidationError(checked.error);
  const client = getMerchantAuthClient();
  const [inventory, remote] = await Promise.all([
    loadKarivFeedInventory(supabaseAdmin, store.id),
    readKarivProducts(client, account),
  ]);
  if (inventory.offers.size > karivGmcQuotaThreshold()) {
    throw new ValidationError("The eligible catalog exceeds the configured Google product limit. Check the limit before syncing.");
  }
  const source = "accounts/" + account + "/dataSources/" + sourceId;
  const conflict = (id: string) => remote.has(id) && remote.get(id)!.dataSource !== source;
  const paused = inventory.account.mode === "standard";
  return { store, account, source, client, inventory, remote, conflict, paused };
}

function blockers({ corrections, skipped }: Inventory) {
  // Each excluded watch can have several issues. Replace first-reason totals
  // for these checks with complete counts without double counting any watch.
  const reasons = { ...skipped };
  for (const field of ["account_unconfirmed", "checkout_unavailable", "seller_identity", "age_group", "gender", "color", "copy_review"]) {
    const count = corrections.filter(row => row.excluded && row.fields.includes(field)).length;
    if (count) reasons[field] = count;
  }
  return reasons;
}

export async function reviewKarivProducts(form: FormData): Promise<ActionResult<KarivSyncReview>> {
  try {
    const { inventory, remote, source, conflict, paused } = await snapshot(form);
    const available = paused ? [] : Array.from(inventory.offers.keys());
    const readyIds = available.filter(id => !conflict(id));
    const unavailable = inventory.products.flatMap(product => {
      const reason = karivEligibilityIssue(product);
      return reason ? [{ id: product.id, name: product.name, reason }] : [];
    });
    // The XML report counts only the first exclusion. Stock issues may overlap
    // earlier checks, so count the same full list that the dashboard displays.
    const reasons = blockers(inventory);
    if (unavailable.length) reasons.unavailable = unavailable.length;
    return ok({
      active: inventory.products.length,
      readyIds,
      processed: Array.from(remote.values()).filter(row => row.dataSource === source).length,
      matched: readyIds.filter(id => remote.has(id)).length,
      conflicts: available.length - readyIds.length,
      paused,
      reasons,
      unavailable,
    });
  } catch (error) {
    return { success: false, error: safeError(error), fieldErrors: {} };
  }
}

// Use the same parent > category order and German names as the XML source.
async function germanCategories(storeId: string, language: string) {
  const rows = await loadKarivRows(after => {
    const query = supabaseAdmin.from("categories").select("id,name,parent_id").eq("store_id", storeId);
    return (after ? query.gt("id", after) : query).order("id").limit(500);
  });
  const names = new Map<string, string>();
  if (language.trim().toLowerCase() === "de") {
    for (const row of rows) names.set(row.id, row.name);
  } else {
    const translations = await loadMerchantTranslationRows(rows.map(c => c.id), async (ids, from, to) =>
      await supabaseAdmin.from("translations").select("entity_id,locale,field_name,value", { count: "exact" })
        .eq("store_id", storeId).eq("entity_type", "category").eq("locale", "de").eq("field_name", "name")
        .in("entity_id", ids).order("id").range(from, to));
    for (const row of translations) if (row.value.trim()) names.set(row.entity_id, row.value.trim());
  }
  return new Map(rows.map(row => {
    const name = names.get(row.id);
    const parent = row.parent_id && names.get(row.parent_id);
    return [row.id, name && parent ? parent + " > " + name : name];
  }));
}

const batch = z.array(z.string().uuid()).min(1).max(MERCHANT_SYNC_BATCH_SIZE);

export async function syncKarivProducts(form: FormData, ids: string[]): Promise<BulkSyncReport> {
  const report: BulkSyncReport = { kind: "processed", results: [] };
  try {
    if (!batch.safeParse(ids).success || new Set(ids).size !== ids.length) {
      throw new ValidationError("The watch selection is invalid. Refresh the product check.");
    }
    const { account, source, client, store, inventory, conflict, paused } = await snapshot(form);
    if (paused) throw new ValidationError("Product exports are paused pending confirmation of the marketplace seller setup.");
    const names = await germanCategories(store.id, store.google_content_language);
    const started = Date.now();
    for (const productId of ids) {
      if (report.results.length && Date.now() - started > 15000) break;
      const offer = inventory.offers.get(productId);
      const row = { productId, name: offer?.text.name || productId };
      if (!offer || conflict(productId)) {
        report.results.push({ ...row, status: "skipped", error: offer
          ? "This offer belongs to another Google source." : "This watch no longer passes the feed checks." });
        continue;
      }
      const { product } = offer;
      const brand = (product.brand_id && inventory.brands.get(product.brand_id)) || product.brand;
      if (!brand || product.store_id !== store.id || product.id !== productId ||
          (inventory.account.mode === "multi-seller" && !offer.externalSellerId)) {
        throw new ValidationError("A watch is missing its verified brand, seller or store assignment. Refresh the product check.");
      }
      const input = karivMerchantInput(offer, brand, product.category_id ? names.get(product.category_id) : null);
      try {
        await sendKarivInput(client, account, source, input);
        report.results.push({ ...row, status: "synced" });
      } catch (error) {
        if (!(error instanceof KarivMerchantRemoteError) || error.status !== 400) throw error;
        report.results.push({ ...row, status: "failed", error: error.message });
      }
    }
  } catch (error) {
    report.error = safeError(error);
  }
  return report;
}

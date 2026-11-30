// Read-only audit of the old API source during migration to a scheduled XML feed.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { KARIV_GLAMOUR_STORE_ID } from "../lib/tenant-ids.js";
import { isKarivEligible } from "../lib/kariv-gmc-policy.ts";
import { karivGmcQuotaThreshold } from "../lib/kariv-gmc-guard.ts";
import type { MerchantIdentity } from "../lib/merchant-api-client.ts";

type Watch = { id: string; store_id: string; status: string; stock_quantity: number; attributes: Record<string, unknown> | null };
type Remote = MerchantIdentity & {
  name: string; dataSource?: string; legacyLocal?: boolean; productAttributes?: { link?: string };
};
type Source = { name: string; input?: string; primaryProductDataSource?: object };
type Scope = { source: string; exclusive: boolean };
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const watchFields = "id,store_id,status,stock_quantity,attributes";
const targets = new Set(["24kariv.com", "karivglamour.com"]);

function isKarivLink(link?: string): boolean {
  if (!link) return false;
  try {
    const url = new URL(link);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password &&
      targets.has(url.hostname.toLowerCase().replace(/^www\./, ""));
  } catch { return false; }
}

export function cleanupReason(item: Remote, watch: Watch | undefined, scope: Scope) {
  if (!item.dataSource || item.dataSource !== scope.source) return "other-source";
  if (!scope.exclusive) return "shared-source";
  if (item.legacyLocal || !item.contentLanguage || !item.feedLabel || !uuid.test(item.offerId) ||
      !isKarivLink(item.productAttributes?.link)) return "unproven-ownership";
  if (watch && watch.store_id !== KARIV_GLAMOUR_STORE_ID) return "other-store";
  if (!watch) return "orphan";
  if (!isKarivEligible(watch)) return "inactive";
  if (item.contentLanguage !== "de" || item.feedLabel !== "DE") return "obsolete-target";
  return "keep";
}
const needsReview = (reason: string) => ["orphan", "inactive", "obsolete-target"].includes(reason);

export async function listAllPages<T>(read: (token?: string) => Promise<{ items: T[]; nextPageToken?: string }>): Promise<T[]> {
  const items: T[] = [], seen = new Set<string>();
  let token: string | undefined;
  do {
    const page = await read(token);
    if (!Array.isArray(page.items)) throw new Error("Incomplete Google list response");
    items.push(...page.items);
    token = page.nextPageToken;
    if (token && (typeof token !== "string" || seen.has(token))) throw new Error("Invalid Google pagination token");
    if (token) seen.add(token);
  } while (token);
  return items;
}

type CleanupIO = {
  readOwners(ids: string[]): Promise<Pick<Watch, "id" | "store_id">[]>;
  log(row: object): void;
};
export async function reconcile(
  items: Remote[], inventory: Map<string, Watch>, scope: Scope, io: CleanupIO
) {
  const names = new Set<string>();
  const summary = { mode: "audit", remote: items.length, synced: 0, skipped: 0, needsReview: 0, deleted: 0 };
  // The main inventory is store-scoped. Check apparent orphans across tenants
  // before reporting candidates, including in read-only mode.
  const orphanIds = [...new Set(items.filter(item =>
    cleanupReason(item, inventory.get(item.offerId), scope) === "orphan"
  ).map(item => item.offerId))];
  const foreignIds = new Set<string>();
  for (let i = 0; i < orphanIds.length; i += 80) {
    const ids = orphanIds.slice(i, i + 80);
    for (const owner of await io.readOwners(ids)) {
      if (!ids.includes(owner.id) || !owner.store_id || foreignIds.has(owner.id))
        throw new Error("Inconsistent listing ownership lookup");
      if (owner.store_id === KARIV_GLAMOUR_STORE_ID) throw new Error("Kariv inventory changed during enumeration; rerun cleanup");
      foreignIds.add(owner.id);
    }
  }
  for (const item of items) {
    if (!item.name || names.has(item.name)) throw new Error("Missing or duplicate Google product resource; rerun the inventory");
    names.add(item.name);
    let reason = cleanupReason(item, inventory.get(item.offerId), scope);
    if (reason === "orphan" && foreignIds.has(item.offerId)) reason = "other-store";
    if (needsReview(reason)) {
      summary.needsReview++;
      io.log({ action: "review", name: item.name, source: item.dataSource, reason });
    } else {
      summary.skipped++;
      // Surface ambiguous or cross-source Kariv records for manual source review.
      if (reason !== "keep" && (item.dataSource === scope.source || isKarivLink(item.productAttributes?.link)))
        io.log({ action: "skip", name: item.name, source: item.dataSource, reason });
    }
  }
  return summary;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== "--help" && arg !== "--dry-run")) {
    throw new Error("Kariv XML migration audit is read-only. Run without --apply or deletion options.");
  }
  if (args.includes("--help")) {
    console.log("node --env-file=.env.local scripts/sync-gmc-cleanup.ts\nReports historical API products for review. No products are written or deleted.");
    return;
  }
  const threshold = karivGmcQuotaThreshold();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
  const { createClient } = await import("@supabase/supabase-js");
  const api = await import("../lib/merchant-api-client.ts");
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const auth = api.getMerchantAuthClient();
  const emit = (record: object) => console.log(JSON.stringify(record));
  const { data: store, error: storeError } = await db.from("stores").select("google_merchant_id,google_merchant_datasource_id")
    .eq("id", KARIV_GLAMOUR_STORE_ID).single();
  if (storeError) throw new Error(storeError.message);
  const account = String(store.google_merchant_id), sourceId = String(store.google_merchant_datasource_id);
  if (!/^\d+$/.test(account) || !/^\d+$/.test(sourceId)) throw new Error("Kariv has no valid Merchant account and API source configured");
  const accountName = `accounts/${account}`, source = `${accountName}/dataSources/${sourceId}`;
  async function exclusiveOwnership() {
    const { data, count, error } = await db.from("stores").select("id", { count: "exact" })
      .eq("google_merchant_id", account).eq("google_merchant_datasource_id", sourceId);
    if (error || count == null || !data?.some(owner => owner.id === KARIV_GLAMOUR_STORE_ID))
      throw new Error(error?.message || "Kariv no longer owns the configured Merchant source");
    return count === 1;
  }
  const scope = { source, exclusive: await exclusiveOwnership() };

  async function googlePage<T>(endpoint: string, field: string, token?: string) {
    const url = new URL(endpoint);
    url.searchParams.set("pageSize", "250");
    if (token) url.searchParams.set("pageToken", token);
    const { data } = await auth.request<{ [key: string]: unknown }>({ url: url.toString(), method: "GET", timeout: 25000 });
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid Google list response");
    return { items: (data[field] ?? []) as T[], nextPageToken: data.nextPageToken as string | undefined };
  }
  const sources = await listAllPages<Source>(token => googlePage(`${api.DATASOURCES_API}/${accountName}/dataSources`, "dataSources", token));
  const configured = sources.find(s => s.name === source);
  if (!configured || configured.input !== "API" || !configured.primaryProductDataSource)
    throw new Error("Configured Kariv source is not a verified primary API source");

  async function countWatches() {
    const { count, error } = await db.from("products").select("id", { head: true, count: "exact" }).eq("store_id", KARIV_GLAMOUR_STORE_ID);
    if (error || count === null) throw new Error(error?.message || "Inventory count unavailable");
    return count;
  }
  const expected = await countWatches();
  const inventory = new Map<string, Watch>();
  let lastId = "";
  for (;;) {
    let query = db.from("products").select(watchFields).eq("store_id", KARIV_GLAMOUR_STORE_ID).order("id").limit(250);
    if (lastId) query = query.gt("id", lastId);
    const { data, error } = await query;
    if (error || !Array.isArray(data)) throw new Error(error?.message || "Incomplete Supabase inventory");
    if (!data.length) break;
    for (const row of data) {
      if (row.store_id !== KARIV_GLAMOUR_STORE_ID || !uuid.test(row.id) || row.id <= lastId)
        throw new Error("Inconsistent inventory order or store");
      inventory.set(row.id, row);
      lastId = row.id;
    }
  }
  if (inventory.size !== expected || expected !== await countWatches()) throw new Error("Inventory changed during enumeration; rerun cleanup");
  const items = await listAllPages<Remote>(token => googlePage(`${api.PRODUCTS_API}/${accountName}/products`, "products", token));
  if (items.some(item => !item.name?.startsWith(`${accountName}/products/`))) throw new Error("Unexpected Google product account");
  const sourceCounts = new Map<string, number>();
  for (const item of items) sourceCounts.set(item.dataSource || "unknown", (sourceCounts.get(item.dataSource || "unknown") || 0) + 1);
  for (const s of sources) emit({ action: "source", name: s.name, input: s.input, configured: s.name === source, count: sourceCounts.get(s.name) || 0 });
  const eligible = [...inventory.values()].filter(isKarivEligible).length;
  const ownedCount = sourceCounts.get(source) || 0;
  emit({ action: "inventory", account, source, exclusive: scope.exclusive, inventory: inventory.size,
    generated: eligible, remoteAccount: items.length, configuredSourceProducts: ownedCount, threshold });
  if (Math.max(eligible, ownedCount) > threshold) console.error(JSON.stringify({ event: "kariv_gmc_quota_exceeded", severity: "alert", run: "cleanup", threshold, generated: eligible, configuredSourceProducts: ownedCount }));
  const summary = await reconcile(items, inventory, scope, {
    async readOwners(ids) {
      const { data, count, error } = await db.from("products").select("id,store_id", { count: "exact" }).in("id", ids);
      if (error || !Array.isArray(data) || count !== data.length)
        throw new Error(error?.message || "Incomplete cross-store ownership lookup");
      return data;
    },
    log: emit,
  });
  emit({ event: "kariv_gmc_run", run: "cleanup", action: "complete", ...summary });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(error instanceof Error ? error.message : "Cleanup failed"); process.exitCode = 1; });
}

// Usage: node --env-file=.env.local scripts/sync-gmc-cleanup.ts [--apply] [--max-deletes=500]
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
type Options = { apply: boolean; maxDeletes: number };
class SourceChanged extends Error {}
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
const removes = (reason: string) => ["orphan", "inactive", "obsolete-target"].includes(reason);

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
  readItem(item: Remote): Promise<Remote | undefined>;
  readWatch(id: string): Promise<Watch | undefined>;
  remove(item: Remote): Promise<"deleted" | "absent">;
  requeue(id: string): Promise<void>;
  log(row: object): void;
};
export async function reconcile(
  items: Remote[], inventory: Map<string, Watch>, scope: Scope, options: Options, io: CleanupIO
) {
  const planned: Remote[] = [], names = new Set<string>();
  const summary = { mode: options.apply ? "apply" : "dry-run", remote: items.length,
    synced: 0, skipped: 0, planned: 0, deleted: 0, alreadyAbsent: 0, failed: 0, requeued: 0 };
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
    if (removes(reason)) {
      planned.push(item);
      io.log({ action: "candidate", name: item.name, source: item.dataSource, reason });
    } else {
      summary.skipped++;
      // Surface ambiguous or cross-source Kariv records for manual source review.
      if (reason !== "keep" && (item.dataSource === scope.source || isKarivLink(item.productAttributes?.link)))
        io.log({ action: "skip", name: item.name, source: item.dataSource, reason });
    }
  }
  summary.planned = planned.length;
  if (!options.apply) return summary;
  if (planned.length > options.maxDeletes) throw new Error(`Refusing to apply ${planned.length} deletions with --max-deletes=${options.maxDeletes}; inspect the dry-run and set a deliberate limit`);
  for (const item of planned) {
    try {
      const current = await io.readItem(item);
      if (!current) { summary.alreadyAbsent++; continue; }
      if (current.name.split("/products/")[0] !== item.name.split("/products/")[0] || current.offerId !== item.offerId ||
          current.feedLabel !== item.feedLabel || current.contentLanguage !== item.contentLanguage) {
        throw new Error("Processed product identity changed during cleanup");
      }
      const reason = cleanupReason(current, await io.readWatch(current.offerId), scope);
      if (!removes(reason)) { summary.skipped++; continue; }
      const result = await io.remove(current);
      if (result === "deleted") summary.deleted++; else summary.alreadyAbsent++;
      // If this listing sold then reactivated across the Google write, restore its canonical tuple
      // through the same durable lifecycle worker that serves ordinary dealer/admin changes.
      if (current.feedLabel === "DE" && current.contentLanguage === "de") {
        const after = await io.readWatch(current.offerId);
        if (after?.store_id === KARIV_GLAMOUR_STORE_ID && isKarivEligible(after)) {
          await io.requeue(after.id);
          summary.requeued++;
        }
      }
    } catch (error) {
      if (error instanceof SourceChanged) throw error;
      summary.failed++;
      io.log({ action: "error", name: item.name, message: error instanceof Error ? error.message : "Unknown error" });
    }
  }
  return summary;
}

function settings(argv: string[]): Options {
  let maxDeletes = 500;
  for (const arg of argv) {
    if (arg === "--apply") continue;
    if (!/^--max-deletes=\d+$/.test(arg)) throw new Error(`Unknown argument: ${arg}`);
    maxDeletes = Number(arg.slice("--max-deletes=".length));
    if (!Number.isSafeInteger(maxDeletes)) throw new Error("Invalid --max-deletes");
  }
  return { apply: argv.includes("--apply"), maxDeletes };
}

async function main() {
  if (process.argv.includes("--help")) {
    console.log("node --env-file=.env.local scripts/sync-gmc-cleanup.ts [--apply] [--max-deletes=500]\nDefault: read-only. --apply removes only verified Kariv API inputs.");
    return;
  }
  const options = settings(process.argv.slice(2));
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
      throw new SourceChanged(error?.message || "Kariv no longer owns the configured Merchant source");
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
  const summary = await reconcile(items, inventory, scope, options, {
    async readOwners(ids) {
      const { data, count, error } = await db.from("products").select("id,store_id", { count: "exact" }).in("id", ids);
      if (error || !Array.isArray(data) || count !== data.length)
        throw new Error(error?.message || "Incomplete cross-store ownership lookup");
      return data;
    },
    async readItem(item) {
      try {
        const { data } = await auth.request<Remote>({ method: "GET", timeout: 25000,
          url: `${api.PRODUCTS_API}/${accountName}/products/${api.merchantProductName(item)}` });
        return data;
      } catch (error) {
        if (api.merchantHttpStatus(error) !== 404) throw error;
        await auth.request({ method: "GET", url: `${api.DATASOURCES_API}/${source}`, timeout: 25000 });
        return undefined;
      }
    },
    async readWatch(id) {
      // A matching row owned by another tenant protects that UUID, even if a storefront link was copied.
      const { data, error } = await db.from("products").select(watchFields).eq("id", id).maybeSingle();
      if (error) throw new Error(error.message);
      return data || undefined;
    },
    async remove(item) {
      if (!await exclusiveOwnership()) throw new SourceChanged("Merchant source is now shared with another store");
      return api.deleteMerchantInput(account, source, item);
    },
    async requeue(id) {
      const { data, error } = await db.rpc("enqueue_kariv_gmc_products", { p_product_ids: [id] });
      if (error || data !== 1) throw new Error(error?.message || "Could not requeue reactivated watch");
    },
    log: emit,
  });
  emit({ event: "kariv_gmc_run", run: "cleanup", action: "complete", ...summary });
  if (summary.failed) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(error instanceof Error ? error.message : "Cleanup failed"); process.exitCode = 1; });
}

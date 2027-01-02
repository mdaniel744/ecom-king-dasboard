import "server-only";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { KARIV_GLAMOUR_STORE_ID } from "@/lib/tenant-ids";
import { markets, newMarket, validMarket, type Market, type MarketConfig } from "./kariv-meta-markets";

// Private, tenant-specific objects keep feed controls separate from Store and
// Google settings. Only the dashboard's authorized server action can provision them.
const bucket = "meta-markets-" + KARIV_GLAMOUR_STORE_ID;
async function exists() {
  const { data, error } = await supabaseAdmin.storage.listBuckets({ search: bucket });
  if (error || !data) throw new Error("Market storage is unavailable.");
  const found = data.find(item => item.name === bucket);
  if (!found) return false;
  if (found.public !== false) throw new Error("Private storage required.");
  return true;
}
async function readFiles(codes: Market[]) {
  const result = Object.fromEntries(codes.map(code => [code, newMarket(code)])) as Record<Market, MarketConfig>;
  if (!(await exists())) return result;
  const objects = supabaseAdmin.storage.from(bucket);
  const { data, error } = await objects.list("", { limit: 100 });
  if (error || !data || data.length >= 100) throw new Error("Could not load market files.");
  await Promise.all(codes.map(async code => {
    const file = code + ".json";
    if (!data.some(item => item.name === file)) return;
    // The storage CDN may serve a previous version after an upsert, even
    // when its max-age is zero. Every stock check and save needs a fresh read.
    const body = await objects.download(file, { cacheNonce: crypto.randomUUID() }, { cache: "no-store" });
    if (body.error || !body.data || body.data.size > 2048) throw new Error("Missing market settings.");
    const value: unknown = JSON.parse(await body.data.text());
    if (!validMarket(code, value)) throw new Error("Invalid market settings.");
    result[code] = value;
  }));
  return result;
}

export function readMarkets() { return readFiles(markets); }
export async function readMarket(code: Market) { return (await readFiles([code]))[code]; }

export async function writeMarket(code: Market, value: MarketConfig) {
  if (!validMarket(code, value)) throw new Error("Invalid settings.");
  if (!(await exists())) {
    const { error } = await supabaseAdmin.storage.createBucket(bucket, {
      public: false, fileSizeLimit: 2048, allowedMimeTypes: ["application/json"],
    });
    if (error && !(await exists())) throw new Error("Market settings are unavailable.");
  }
  const current = await readMarket(code);
  if (current.revision !== value.revision) return null;
  const saved = { locale: value.locale, enabled: value.enabled, currency: value.currency,
    source: value.source, revision: new Date().toISOString() };
  const { error } = await supabaseAdmin.storage.from(bucket).upload(code + ".json", JSON.stringify(saved),
    { upsert: !!current.revision, cacheControl: "0", contentType: "application/json" });
  if (error) throw new Error("Could not save market.");
  const confirmed = await readMarket(code);
  if (confirmed.revision !== saved.revision) return null;
  return confirmed;
}

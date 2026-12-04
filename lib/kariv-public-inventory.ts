import type { SupabaseClient } from "@supabase/supabase-js";
import type { Product } from "./types.ts";
import { KARIV_GLAMOUR_STORE_ID } from "./tenant-ids.js";
import { KARIV_OFFER_TRANSLATION_FIELDS } from "./kariv-merchant-offers.ts";
import { loadVerifiedMarketplaceDealers, resolveListingDealerId } from "./kariv-marketplace-dealers.js";
import { loadMerchantTranslationRows } from "./merchant-translations.ts";

// PostgREST may cap results below the requested limit. An actual empty page
// terminates the scan. Each immutable ID must advance the cursor.
export async function loadKarivRows<T extends { id: string }>(
  fetchPage: (after: string | null) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];
  let after: string | null = null;
  for (;;) {
    const { data, error } = await fetchPage(after);
    if (error || !data) throw error ?? new Error("Catalog lookup returned no data.");
    if (!data.length) return rows;
    const next = data[data.length - 1].id;
    if (!next || (after && next <= after)) throw new Error("Incomplete catalog pagination.");
    rows.push(...data);
    after = next;
  }
}

export async function loadKarivInventory(client: SupabaseClient, storeId: string) {
  if (storeId !== KARIV_GLAMOUR_STORE_ID) throw new Error("Invalid watch marketplace.");
  // Historical per-listing language and dealer columns vary across imports.
  // Raw product records stay inside server-side selectors.
  const products = await loadKarivRows((after) => {
    const query = client.from("products").select("*").eq("store_id", storeId).eq("status", "active");
    return (after ? query.gt("id", after) : query).order("id").limit(500);
  }) as Product[];
  return loadKarivListingInputs(client, storeId, products);
}

export async function loadKarivListingInputs(client: SupabaseClient, storeId: string, products: Product[]) {
  if (storeId !== KARIV_GLAMOUR_STORE_ID || products.some((p) => p.store_id !== storeId)) throw new Error("Invalid watch marketplace.");
  const dealers = await loadVerifiedMarketplaceDealers(client, storeId, products.map(resolveListingDealerId));
  const assigned = products.filter((p) => dealers.has(resolveListingDealerId(p)));
  const [translations, brandRows] = await Promise.all([
    loadMerchantTranslationRows(assigned.map((p) => p.id), async (ids, from, to) =>
      await client.from("translations").select("*", { count: "exact" }).eq("store_id", storeId)
        .eq("entity_type", "product").in("entity_id", ids).in("field_name", KARIV_OFFER_TRANSLATION_FIELDS)
        .order("id").range(from, to)),
    assigned.some((p) => p.brand_id) ? loadKarivRows((after) => {
      const query = client.from("brands").select("id,name").eq("store_id", storeId);
      return (after ? query.gt("id", after) : query).order("id").limit(500);
    }) : [],
  ]);
  const brands = new Map(brandRows.map((row) => [row.id, row.name as string]));
  return { products, translations, dealers, brands };
}

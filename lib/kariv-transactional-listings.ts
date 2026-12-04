import type { Product } from "./types.ts";
import { KARIV_GLAMOUR_STORE_ID } from "./tenant-ids.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadKarivListingInputs, loadKarivRows } from "./kariv-public-inventory.ts";
import { selectKarivPublicListings } from "./kariv-merchant-offers.ts";

export async function readKarivCandidatesForSlugs(
  client: SupabaseClient, storeId: string, segments: string[], wantedIds = new Set<string>(),
): Promise<Product[]> {
  if (storeId !== KARIV_GLAMOUR_STORE_ID) throw new Error("Invalid watch marketplace.");
  const peers = new Set<string>();
  for (let i = 0; i < segments.length; i += 10) {
    const slugs = segments.slice(i, i + 10);
    // A saved slug may coincide with another watch's immutable UUID fallback.
    for (const slug of slugs) {
      if (!wantedIds.has(slug) && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(slug)) peers.add(slug);
    }
    const [base, translated] = await Promise.all([
      loadKarivRows((after) => {
        const query = client.from("products").select("id").eq("store_id", storeId).eq("status", "active").in("slug", slugs);
        return (after ? query.gt("id", after) : query).order("id").limit(200);
      }),
      loadKarivRows<{ id: string; entity_id: string }>((after) => {
        const query = client.from("translations").select("id,entity_id")
          .eq("store_id", storeId).eq("entity_type", "product").eq("field_name", "slug").in("value", slugs);
        return (after ? query.gt("id", after) : query).order("id").limit(200);
      }),
    ]);
    for (const { id } of base) if (!wantedIds.has(id)) peers.add(id);
    for (const { entity_id } of translated) if (!wantedIds.has(entity_id)) peers.add(entity_id);
  }
  const ids = [...peers];
  const matches: Product[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const products = await loadKarivRows<Product>((after) => {
      const query = client.from("products").select("*").eq("store_id", storeId).eq("status", "active").in("id", ids.slice(i, i + 50));
      return (after ? query.gt("id", after) : query).order("id").limit(50);
    });
    matches.push(...products);
  }
  return matches;
}

/** Use the feed's baseline publication decision before creating an inquiry or order.
 * Only load full watch records for the requested IDs and possible canonical collisions.
 */
export async function readKarivTransactionalListings(client: SupabaseClient, storeId: string, products: Product[]) {
  const inputs = await loadKarivListingInputs(client, storeId, products);
  const { listings } = selectKarivPublicListings(products, inputs.translations, inputs.dealers, inputs.brands);
  if (!listings.size) return listings;

  const segments = [...listings.values()].map(({ canonical }) =>
    decodeURIComponent(new URL(canonical).pathname.slice("/product/".length)));
  const ids = new Set(products.map((product) => product.id));
  const peers = await readKarivCandidatesForSlugs(client, storeId, segments, ids);
  if (!peers.length) return listings;
  const extra = await loadKarivListingInputs(client, storeId, peers);
  // Evaluate each candidate independently. Even two peers sharing a slug
  // still collide with the requested watch that owns that same address.
  const translationsById = new Map<string, typeof extra.translations>();
  for (const row of extra.translations) {
    const batch = translationsById.get(row.entity_id);
    if (batch) batch.push(row);
    else translationsById.set(row.entity_id, [row]);
  }
  const occupied = new Set<string>();
  for (const product of peers) {
    const { listings: candidates } = selectKarivPublicListings([product], translationsById.get(product.id) ?? [], extra.dealers, extra.brands);
    const peer = candidates.get(product.id);
    if (peer) occupied.add(peer.canonical);
  }
  for (const [id, listing] of listings) if (occupied.has(listing.canonical)) listings.delete(id);
  return listings;
}

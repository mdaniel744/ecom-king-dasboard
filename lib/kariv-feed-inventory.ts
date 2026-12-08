import type { SupabaseClient } from "@supabase/supabase-js";
import { karivFeedAccount } from "./kariv-feed-account.ts";
import { loadKarivInventory } from "./kariv-public-inventory.ts";
import { selectKarivOffers } from "./kariv-merchant-offers.ts";
import { wasPublishedKarivOffer } from "./kariv-published-offer-ids.mjs";

export async function loadKarivFeedInventory(client: SupabaseClient, storeId: string, policy: "published" | "escrow-preview" = "published") {
  const account = karivFeedAccount();
  const inventory = await loadKarivInventory(client, storeId);
  const preserve = policy === "published" ? wasPublishedKarivOffer : () => false;
  const select = (ready: ReadonlySet<string>) => selectKarivOffers(inventory.products, inventory.translations,
    inventory.dealers, inventory.brands, ready, account, preserve);
  // If no new offer could qualify, the published feed doesn't depend on the escrow RPC at all.
  // Always generate from today's inventory: a preserved ID is not a cached price or permission to sell.
  if (policy === "published") {
    const candidates = select(new Set(inventory.dealers.keys()));
    if (![...candidates.offers.keys()].some(id => !preserve(id))) {
      return { ...inventory, ...candidates, account };
    }
  }
  const checkoutDealers = new Set<string>();
  if (inventory.dealers.size) {
    let after: string | null = null;
    for (;;) {
      const query = client.rpc("kariv_escrow_checkout_ready_dealers", { p_store_id: storeId }).select("dealer_user_id");
      const page: {data: unknown; error: unknown} =
        await (after ? query.gt("dealer_user_id", after) : query).order("dealer_user_id").limit(500);
      if (page.error || !Array.isArray(page.data)) throw page.error ?? new Error("Checkout availability could not be verified.");
      if (!page.data.length) break;
      for (const row of page.data) {
        if (typeof row.dealer_user_id !== "string" || !row.dealer_user_id || checkoutDealers.has(row.dealer_user_id)) {
          throw new Error("Invalid dealer checkout availability response.");
        }
        checkoutDealers.add(row.dealer_user_id);
      }
      after = page.data[page.data.length - 1].dealer_user_id;
    }
  }
  const selected = select(checkoutDealers);
  return { ...inventory, ...selected, account };
}

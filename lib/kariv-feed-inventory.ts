import type { SupabaseClient } from "@supabase/supabase-js";
import { karivFeedAccount } from "./kariv-feed-account.ts";
import { loadKarivInventory } from "./kariv-public-inventory.ts";
import { selectKarivOffers } from "./kariv-merchant-offers.ts";

// Verifies that the customer can place an order. Releasing bank details and
// collecting payment remain separate checks in the storefront.
export const KARIV_INVOICE_DEALERS_RPC = "kariv_invoice_checkout_ready_dealers";

export async function loadKarivFeedInventory(client: SupabaseClient, storeId: string) {
  return loadInventory(client, storeId, "api");
}

/** Prepare seller-identified files without granting API publication rights. */
export async function loadKarivXmlInventory(client: SupabaseClient, storeId: string) {
  return loadInventory(client, storeId, "xml");
}

async function loadInventory(client: SupabaseClient, storeId: string, destination: "api" | "xml") {
  const account = karivFeedAccount();
  const inventory = await loadKarivInventory(client, storeId);
  const checkoutDealers = new Set<string>();
  if (inventory.dealers.size) {
    let after: string | null = null;
    for (;;) {
      const query = client.rpc(KARIV_INVOICE_DEALERS_RPC, { p_store_id: storeId }).select("dealer_user_id,policy_revision");
      const page: {data: unknown; error: unknown} =
        await (after ? query.gt("dealer_user_id", after) : query).order("dealer_user_id").limit(500);
      if (page.error || !Array.isArray(page.data)) throw page.error ?? new Error("Checkout availability could not be verified.");
      if (!page.data.length) break;
      for (const row of page.data) {
        if (!Number.isSafeInteger(row.policy_revision) || row.policy_revision <= 0 ||
            typeof row.dealer_user_id !== "string" || !row.dealer_user_id || checkoutDealers.has(row.dealer_user_id)) {
          throw new Error("Invalid dealer checkout availability response.");
        }
        checkoutDealers.add(row.dealer_user_id);
      }
      after = page.data[page.data.length - 1].dealer_user_id;
    }
  }
  const selected = selectKarivOffers(inventory.products, inventory.translations, inventory.dealers,
    inventory.brands, checkoutDealers, account, destination);
  return { ...inventory, ...selected, account };
}

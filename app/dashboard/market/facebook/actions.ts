"use server";

import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { getCurrentStore } from "@/lib/get-current-store";
import { isKarivMerchantStore, getMerchantFeedMarkets } from "@/lib/merchant-locales";
import { writeMarket } from "@/lib/kariv-meta-settings";
import { isMarket, validMarket, type MarketConfig } from "@/lib/kariv-meta-markets";

export async function saveMetaMarket(code: string, value: MarketConfig) {
  const { userId } = await auth();
  if (!userId) return { error: "Sign in to edit market settings." };
  const store = await getCurrentStore();
  if (!isKarivMerchantStore(store) || store.owner_user_id !== userId)
    return { error: "Only the Kariv store owner can change market settings." };
  if (!isMarket(code) || !validMarket(code, value))
    return { error: "Check the language, currency and source ID. Live inventory requires EUR." };
  if (value.enabled && !getMerchantFeedMarkets(store).includes("DE"))
    return { error: "Enable the DE feed in Delivery Markets before using live inventory." };
  try {
    const saved = await writeMarket(code, value);
    if (!saved) return { error: "Settings changed. Refresh this page before saving again." };
    revalidatePath("/dashboard/market/facebook");
    return { saved };
  } catch {
    return { error: "Could not verify the saved settings. Refresh and try again." };
  }
}

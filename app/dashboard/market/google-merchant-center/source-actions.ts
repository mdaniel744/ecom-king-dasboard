"use server";

import { revalidatePath } from "next/cache";
import { ok, toActionResult, type ActionResult } from "@/lib/action-result";
import { getCurrentStore } from "@/lib/get-current-store";
import { DATASOURCES_API, getMerchantAuthClient, GoogleMerchantConfigError } from "@/lib/merchant-api-client";
import { isKarivMerchantStore } from "@/lib/merchant-locales";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { ValidationError } from "@/lib/validation";

function readId(form: FormData, key: string, label: string) {
  const value = form.get(key);
  if (typeof value !== "string") throw new ValidationError("Refresh the page and enter both IDs.");
  const id = value.trim();
  if (id && !/^[1-9]\d{0,18}$/.test(id)) {
    throw new ValidationError("Enter the numeric " + label + " without spaces or punctuation.");
  }
  return id || null;
}

async function sourceForStore(form: FormData, checking: boolean) {
  const store = await getCurrentStore();
  if (!isKarivMerchantStore(store) || form.get("store_id") !== store.id) {
    throw new ValidationError("Open Google Merchant Center for 24Kariv to manage this source.");
  }
  const account = readId(form, "google_merchant_id", "Merchant Center ID");
  const source = readId(form, "google_merchant_datasource_id", "API Data Source ID");
  if (!!account !== !!source) {
    throw new ValidationError("Enter both IDs, or clear both fields to remove the saved connection.");
  }
  if (checking && (!account || !source || account !== store.google_merchant_id ||
      source !== store.google_merchant_datasource_id)) {
    throw new ValidationError("Save both IDs for 24Kariv before checking the connection.");
  }
  if (account) {
    // ECOM uses one service account. Do not let this store query another tenant's account.
    const { data, error } = await supabaseAdmin.from("stores").select("id")
      .eq("google_merchant_id", account).neq("id", store.id).limit(1);
    if (error || !data) throw new ValidationError("Could not verify the account assignment. Try again.");
    if (data.length) throw new ValidationError("This Merchant Center account is already assigned to another store.");
  }
  return { storeId: store.id, account, source };
}

// Keep product language settings and the scheduled XML feed independent of these IDs.
export async function saveKarivMerchantSource(form: FormData): Promise<ActionResult> {
  try {
    const { storeId, account, source } = await sourceForStore(form, false);
    const { error } = await supabaseAdmin.from("stores").update({
      google_merchant_id: account,
      google_merchant_datasource_id: source,
    }).eq("id", storeId).select("id").single();
    if (error) throw error;
    revalidatePath("/dashboard/market/google-merchant-center");
    return ok();
  } catch (error) {
    return toActionResult(error);
  }
}

type MerchantSource = {
  name: string;
  input: string;
  primaryProductDataSource?: {
    feedLabel?: string;
    contentLanguage?: string;
    countries?: string[];
  };
};

async function readGoogleSource(name: string) {
  try {
    const { data } = await getMerchantAuthClient().request<MerchantSource>({
      method: "GET", url: DATASOURCES_API + "/" + name, timeout: 10000, retry: false,
    });
    return data;
  } catch (error) {
    if (error instanceof GoogleMerchantConfigError) {
      throw new ValidationError("Ask your ECOM administrator to configure the Google service account.");
    }
    const status = (error as { response?: { status?: number } })?.response?.status;
    if (status === 401 || status === 403) {
      throw new ValidationError("Google denied access. Check the ECOM service account’s permissions in Merchant Center.");
    }
    if (status === 404) throw new ValidationError("Google could not find this data source. Check both IDs.");
    throw new ValidationError("Could not reach the Google data source. Try again later.");
  }
}

export async function checkKarivMerchantSource(form: FormData): Promise<ActionResult> {
  try {
    const { account, source } = await sourceForStore(form, true);
    const name = "accounts/" + account + "/dataSources/" + source;
    const data = await readGoogleSource(name);
    const primary = data?.primaryProductDataSource;
    if (data?.name !== name || data.input !== "API" || !primary) {
      throw new ValidationError("Choose a primary product data source with API as its input method.");
    }
    if ((primary.contentLanguage && primary.contentLanguage !== "de") ||
        (primary.feedLabel && primary.feedLabel !== "DE") ||
        (primary.countries?.length && !primary.countries.includes("DE"))) {
      throw new ValidationError("Choose a source that supports German products in Germany with feed label DE.");
    }
    return ok();
  } catch (error) {
    return toActionResult(error);
  }
}

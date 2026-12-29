import type { JWT } from "google-auth-library";
import type { karivMerchantInput } from "./kariv-merchant-input.ts";
import { PRODUCTS_API } from "./merchant-api-client.ts";

type Client = Pick<JWT, "request">;
type ProductRef = { dataSource: string; name: string };
const PAGE_SIZE = 1000;
const MAX_PAGES = 50;
const numericId = /^[1-9]\d{0,18}$/;

export class KarivMerchantRemoteError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "KarivMerchantRemoteError";
    this.status = status;
  }
}

function remoteError(error: unknown) {
  const status = (error as { response?: { status?: number } })?.response?.status;
  switch (status) {
    case 401:
    case 403:
      return new KarivMerchantRemoteError("Google denied access. Check the Merchant Center service account permissions.", status);
    case 404:
      return new KarivMerchantRemoteError("Google could not find the Merchant Center account or data source.", status);
    case 429:
      return new KarivMerchantRemoteError("Google's request limit was reached. Try again later.", status);
    case 400:
      return new KarivMerchantRemoteError("Google rejected the request. Check the product and data source settings.", status);
    default:
      return new KarivMerchantRemoteError("Google did not confirm the request. Check Merchant Center before retrying.", status);
  }
}

function accountName(account: string) {
  if (typeof account !== "string" || !numericId.test(account)) {
    throw new KarivMerchantRemoteError("Check the saved Merchant Center account ID.");
  }
  return "accounts/" + account;
}

function validSource(value: unknown, parent: string): value is string {
  const prefix = parent + "/dataSources/";
  return typeof value === "string" && value.startsWith(prefix) && numericId.test(value.slice(prefix.length));
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validOfferId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.trim() === id;
}

// Inserting an existing offer into a different primary source can move it.
// Never filter this snapshot by the destination source or return a partial map.
export async function readKarivProducts(client: Client, account: string): Promise<Map<string, ProductRef>> {
  const parent = accountName(account);
  const products = new Map<string, ProductRef>();
  const tokens = new Set<string>();
  const url = new URL(PRODUCTS_API + "/" + parent + "/products");
  url.searchParams.set("pageSize", String(PAGE_SIZE));
  url.searchParams.set("fields", "nextPageToken,products(name,offerId,contentLanguage,feedLabel,legacyLocal,dataSource)");
  const deadline = Date.now() + 25_000;
  for (let page = 0; page < MAX_PAGES; page++) {
    const timeout = Math.min(10_000, deadline - Date.now());
    if (timeout <= 0) break;
    let data: unknown;
    try {
      ({ data } = await client.request<unknown>({ method: "GET", url: url.toString(), timeout, retry: false }));
    } catch (error) {
      throw remoteError(error);
    }
    if (!record(data) || Object.keys(data).some(key => key !== "products" && key !== "nextPageToken")) {
      throw new KarivMerchantRemoteError("Google returned an invalid product list.");
    }
    // Google's JSON representation may omit an empty repeated field, even on a page with a next token.
    const rows = "products" in data ? data.products : [];
    if (!Array.isArray(rows) || rows.length > PAGE_SIZE) {
      throw new KarivMerchantRemoteError("Google returned an incomplete or oversized product list.");
    }
    for (const row of rows) {
      if (!record(row) || typeof row.contentLanguage !== "string" || !row.contentLanguage.trim() ||
          typeof row.feedLabel !== "string" || !row.feedLabel.trim() ||
          ("legacyLocal" in row && typeof row.legacyLocal !== "boolean")) {
        throw new KarivMerchantRemoteError("Google returned incomplete product details.");
      }
      if (row.legacyLocal || row.contentLanguage !== "de" || row.feedLabel !== "DE") continue;
      const { offerId, name, dataSource } = row;
      if (!validOfferId(offerId) || name !== parent + "/products/de~DE~" + offerId || !validSource(dataSource, parent)) {
        throw new KarivMerchantRemoteError("Could not verify the product or its primary data source in Merchant Center.");
      }
      if (products.has(offerId)) throw new KarivMerchantRemoteError("Google returned a duplicate German offer.");
      products.set(offerId, { name, dataSource });
    }
    if (!("nextPageToken" in data)) return products;
    const token = data.nextPageToken;
    if (typeof token !== "string" || !token.trim() || token.length > 8192 || tokens.has(token)) {
      throw new KarivMerchantRemoteError("Google returned an invalid or repeated product page token.");
    }
    tokens.add(token);
    url.searchParams.set("pageToken", token);
  }
  throw new KarivMerchantRemoteError("The Merchant Center product list could not be checked within the sync limits.");
}

function onlineGermanOffer(value: unknown) {
  return record(value) && value.contentLanguage === "de" && value.feedLabel === "DE" &&
    (value.legacyLocal === undefined || value.legacyLocal === false) && validOfferId(value.offerId);
}

export async function sendKarivInput(
  client: Client, account: string, dataSource: string, input: ReturnType<typeof karivMerchantInput>,
): Promise<void> {
  const parent = accountName(account);
  if (!validSource(dataSource, parent) || !onlineGermanOffer(input)) {
    throw new KarivMerchantRemoteError("Check the German offer and the saved Merchant Center data source.");
  }
  let data: unknown;
  try {
    ({ data } = await client.request<unknown>({
      method: "POST",
      url: PRODUCTS_API + "/" + parent + "/productInputs:insert?dataSource=" + encodeURIComponent(dataSource),
      data: input, timeout: 10_000, retry: false, maxRedirects: 0,
    }));
  } catch (error) {
    throw remoteError(error);
  }
  if (!record(data) || !onlineGermanOffer(data) || data.offerId !== input.offerId) {
    throw new KarivMerchantRemoteError("Google did not confirm the submitted German offer. Check Merchant Center before retrying.");
  }
}

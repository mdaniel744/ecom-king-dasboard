import { JWT } from "google-auth-library";

export class GoogleMerchantConfigError extends Error {}

export const PRODUCTS_API = "https://merchantapi.googleapis.com/products/v1";
export const DATASOURCES_API = "https://merchantapi.googleapis.com/datasources/v1";

let client: JWT | undefined;

export function getMerchantAuthClient(): JWT {
  if (client) return client;
  const key = process.env.GOOGLE_MERCHANT_SERVICE_ACCOUNT_KEY?.trim();
  if (!key) throw new GoogleMerchantConfigError("GOOGLE_MERCHANT_SERVICE_ACCOUNT_KEY is missing.");
  try {
    const value = JSON.parse(key.startsWith("{") ? key : Buffer.from(key, "base64").toString("utf8"));
    if (typeof value.client_email !== "string" || !value.client_email ||
        typeof value.private_key !== "string" || !value.private_key) throw new Error();
    client = new JWT({ email: value.client_email, key: value.private_key,
      scopes: ["https://www.googleapis.com/auth/content"] });
    return client;
  } catch {
    throw new GoogleMerchantConfigError("GOOGLE_MERCHANT_SERVICE_ACCOUNT_KEY is not a valid service account key.");
  }
}

export type MerchantIdentity = { contentLanguage: string; feedLabel: string; offerId: string };

/** Return the product segment specified by Merchant API v1, including for IDs with special characters. */
export function merchantProductName({ contentLanguage, feedLabel, offerId }: MerchantIdentity): string {
  if (!contentLanguage || !feedLabel || !offerId) throw new Error("Incomplete Merchant product identity");
  return Buffer.from([contentLanguage, feedLabel, offerId].join("~"), "utf8").toString("base64url");
}

export function merchantHttpStatus(error: unknown): number | undefined {
  return (error as { response?: { status?: number } } | null)?.response?.status;
}

export async function deleteMerchantInput(accountId: string, dataSource: string, identity: MerchantIdentity): Promise<"deleted" | "absent"> {
  if (!/^\d+$/.test(accountId) || !/^accounts\/\d+\/dataSources\/\d+$/.test(dataSource) ||
      dataSource.split("/")[1] !== accountId) throw new GoogleMerchantConfigError("Invalid Merchant account or data source");
  const url = new URL(`${PRODUCTS_API}/accounts/${accountId}/productInputs/${merchantProductName(identity)}`);
  url.searchParams.set("dataSource", dataSource);
  const auth = getMerchantAuthClient();
  try {
    await auth.request({ method: "DELETE", url: url.toString(), timeout: 25000 });
    return "deleted";
  } catch (error) {
    if (merchantHttpStatus(error) !== 404) throw error;
    // A missing account/source also returns 404. Only a missing product input is idempotent.
    await auth.request({ method: "GET", url: `${DATASOURCES_API}/${dataSource}`, timeout: 25000 });
    return "absent";
  }
}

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

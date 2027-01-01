import "server-only";
import { JWT } from "google-auth-library";

type Scope = "search" | "analytics";
const scopes = {
  search: "https://www.googleapis.com/auth/webmasters.readonly",
  analytics: "https://www.googleapis.com/auth/analytics.readonly",
};
const clients: Partial<Record<Scope, JWT>> = {};

function credentials() {
  const raw = process.env.KARIV_SEO_SERVICE_ACCOUNT_KEY?.trim() ||
    process.env.GOOGLE_MERCHANT_SERVICE_ACCOUNT_KEY?.trim();
  if (!raw) return null;
  try {
    const key = JSON.parse(raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8"));
    if (typeof key.client_email === "string" && /^[\w.-]+@[\w.-]+\.gserviceaccount\.com$/.test(key.client_email) &&
        typeof key.private_key === "string" && key.private_key) {
      return { email: key.client_email as string, key: key.private_key as string };
    }
  } catch { /* No credential content in errors or logs. */ }
  return null;
}

export function reportingEmail() {
  return credentials()?.email ?? null;
}

export async function googleRequest<T>(scope: Scope, url: string, body?: unknown): Promise<T> {
  const target = new URL(url);
  const allowed = scope === "search"
    ? ["https://www.googleapis.com", "https://searchconsole.googleapis.com"]
    : ["https://analyticsdata.googleapis.com"];
  if (!allowed.includes(target.origin) || target.username || target.password) throw new Error("Invalid reporting host.");
  const key = credentials();
  if (!key) throw Object.assign(new Error("Missing reporting credentials."), { code: "credentials" });
  const client = clients[scope] ??= new JWT({ ...key, scopes: [scopes[scope]] });
  try {
    const result = await client.request<T>({
      method: body === undefined ? "GET" : "POST", url, data: body,
      timeout: 10000, retry: false, redirect: "error",
    });
    return result.data;
  } catch (error) {
    // Never bubble up Google's request/config object (may contain authorization headers).
    const response = (error as { response?: { status?: number; data?: {
      error?: { details?: { reason?: string }[]; errors?: { reason?: string }[] }
    } } })?.response;
    const details = response?.data?.error;
    const disabled = details?.details?.some(item => item.reason === "SERVICE_DISABLED") ||
      details?.errors?.some(item => item.reason === "accessNotConfigured");
    throw Object.assign(new Error("Google reporting request failed."), {
      status: response?.status, code: disabled ? "disabled" : "google",
    });
  }
}

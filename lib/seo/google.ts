import "server-only";
import { JWT } from "google-auth-library";

type Scope = "search" | "analytics";
const scopes = {
  search: "https://www.googleapis.com/auth/webmasters.readonly",
  analytics: "https://www.googleapis.com/auth/analytics.readonly",
};
const clients: Partial<Record<Scope, JWT>> = {};
const ECOM_ACCOUNT = "merchant-sync@ecom-king-500706.iam.gserviceaccount.com";
const SEARCH_PROJECT = "ecom-king-500707";

function credentials() {
  const dedicated = process.env.KARIV_SEO_SERVICE_ACCOUNT_KEY?.trim();
  const raw = dedicated || process.env.GOOGLE_MERCHANT_SERVICE_ACCOUNT_KEY?.trim();
  if (!raw) return null;
  try {
    const key = JSON.parse(raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8"));
    if (typeof key.client_email === "string" && /^[\w.-]+@[\w.-]+\.gserviceaccount\.com$/.test(key.client_email) &&
        typeof key.private_key === "string" && key.private_key) {
      // Only this fallback identity has cross-project access for Kariv Search Console.
      const quotaProjectId = !dedicated && key.client_email === ECOM_ACCOUNT ? SEARCH_PROJECT : undefined;
      return { email: key.client_email as string, key: key.private_key as string, quotaProjectId };
    }
  } catch { /* No credential content in errors or logs. */ }
  return null;
}

export function reportingInfo() {
  const key = credentials();
  return {
    email: key?.email ?? null,
    searchQuotaProject: key?.quotaProjectId ?? key?.email.match(/@([\w-]+)\.iam\.gserviceaccount\.com$/)?.[1] ?? null,
  };
}

export async function googleRequest<T>(scope: Scope, url: string, body?: unknown): Promise<T> {
  const target = new URL(url);
  const allowed = scope === "search"
    ? ["https://www.googleapis.com", "https://searchconsole.googleapis.com"]
    : ["https://analyticsdata.googleapis.com"];
  if (!allowed.includes(target.origin) || target.username || target.password) throw new Error("Invalid reporting host.");
  const key = credentials();
  if (!key) throw Object.assign(new Error("Missing reporting credentials."), { code: "credentials" });
  const client = clients[scope] ??= new JWT({
    email: key.email, key: key.key, scopes: [scopes[scope]],
    quotaProjectId: scope === "search" ? key.quotaProjectId : undefined,
  });
  try {
    const result = await client.request<T>({
      method: body === undefined ? "GET" : "POST", url, data: body,
      timeout: 10000, retry: false, redirect: "error",
    });
    return result.data;
  } catch (error) {
    // Never bubble up Google's request/config object (may contain authorization headers).
    const response = (error as { response?: { status?: number; data?: {
      error?: {
        message?: string;
        details?: { reason?: string; metadata?: { permission?: string } }[];
        errors?: { reason?: string }[];
      }
    } } })?.response;
    const details = response?.data?.error;
    const disabled = details?.details?.some(item => item.reason === "SERVICE_DISABLED") ||
      details?.errors?.some(item => item.reason === "accessNotConfigured");
    const projectDenied = client.quotaProjectId && response?.status === 403 && (
      details?.details?.some(item => item.reason === "USER_PROJECT_DENIED" ||
        item.metadata?.permission === "serviceusage.services.use") ||
      details?.errors?.some(item => item.reason === "USER_PROJECT_DENIED") ||
      /serviceusage\.services\.use|permission to use project ecom-king-500707\b/i.test(details?.message ?? "")
    );
    throw Object.assign(new Error("Google reporting request failed."), {
      status: response?.status, code: disabled ? "disabled" : projectDenied ? "project_denied" : "google",
    });
  }
}

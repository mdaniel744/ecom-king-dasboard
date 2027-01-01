import { notFound } from "next/navigation";
import { getCurrentStore } from "@/lib/get-current-store";
import { isLocalDemoMode } from "@/lib/local-demo";
import { isKarivMerchantStore } from "@/lib/merchant-locales";
import { reportingInfo } from "@/lib/seo/google";
import { loadSearch } from "@/lib/seo/search";
import { loadAnalytics } from "@/lib/seo/analytics";
import { loadOrders } from "@/lib/seo/orders";
import { sitemapInventory } from "@/lib/seo/sitemaps";
import { shift } from "@/lib/seo/report";
import { checkIndex } from "./actions";
import { SeoDashboard } from "./dashboard";

export const dynamic = "force-dynamic";

function message(result: PromiseSettledResult<unknown>, searchProject?: string | null) {
  if (result.status === "fulfilled") return null;
  const { code, status } = result.reason ?? {};
  if (searchProject && code === "project_denied") {
    return `Check the reporting account’s serviceusage.services.use permission on Google Cloud project ${searchProject}.`;
  }
  if (searchProject && code === "disabled") return `Enable the Search Console API in Google Cloud project ${searchProject}.`;
  if (code === "disabled") return "The reporting API needs to be enabled in Google Cloud.";
  if (code === "credentials") return "Server credentials are missing or invalid.";
  if (status === 403 && searchProject !== undefined) {
    return "Check read access to 24kariv.com in Search Console. Grant the reporting account Restricted access if needed.";
  }
  if (status === 403) return "Google has not granted this account read access to the property.";
  if (status === 429) return "Google’s reporting quota has been reached. Try again later.";
  return "The report could not be loaded. Refresh to retry.";
}

export default async function Page() {
  const store = await getCurrentStore();
  if (isLocalDemoMode || !isKarivMerchantStore(store)) notFound();
  const now = new Date();
  const today = new Intl.DateTimeFormat("en-CA", {
    year: "numeric", month: "2-digit", day: "2-digit", timeZone: "America/Los_Angeles",
  }).format(now);
  const yesterday = shift(today, -1);
  const start = shift(yesterday, -179);
  const { email, searchQuotaProject } = reportingInfo();
  const [search, orders, analytics, inventory] = await Promise.allSettled([
    loadSearch(start, yesterday), loadOrders(store.id, start, yesterday),
    loadAnalytics(start, yesterday), sitemapInventory(),
  ]);
  return <SeoDashboard data={{
    asOf: now.toISOString(), yesterday,
    search: search.status === "fulfilled" ? search.value : null,
    orders: orders.status === "fulfilled" ? orders.value : null,
    analytics: analytics.status === "fulfilled" ? analytics.value : null,
    inventory: inventory.status === "fulfilled" ? inventory.value : null,
    searchError: message(search, searchQuotaProject), analyticsError: message(analytics),
    email, searchQuotaProject, home: search.status === "fulfilled" ? await checkIndex("/") : null,
  }} />;
}

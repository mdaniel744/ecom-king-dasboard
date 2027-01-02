import { getCurrentStore } from "@/lib/get-current-store";
import { SettingsForm } from "@/app/dashboard/settings/settings-form";
import { getMerchantFeedMarkets, isKarivMerchantStore, KARIV_XML_LOCALES } from "@/lib/merchant-locales";
import { loadKarivXmlInventory } from "@/lib/kariv-feed-inventory";
import { selectKarivXmlOffers } from "@/lib/kariv-xml-copy";
import { karivGmcQuotaThreshold } from "@/lib/kariv-gmc-guard";
import { karivFeedAccount } from "@/lib/kariv-feed-account";
import { supabaseAdmin } from "@/lib/supabase-admin";
import Link from "next/link";
import { KarivXmlFeeds } from "./kariv-xml-feeds";

const correctionLabels: Record<string, string> = {
  color: "Enter the watch or dial color", age_group: "Confirm the age group", gender: "Confirm the intended gender",
  checkout_unavailable: "Verify dealer approval and confirm that customers can place an order by invoice", invalid_gtin: "Verify the manufacturer's GTIN",
  seller_identity: "Verify the registered dealer name and correct the approved application",
  copy_review: "Check the product reference, price, description and specifications with the dealer",
  verify_mpn: "Verify the manufacturer's part number", verify_identifiers: "Check manufacturer identifiers",
};

async function loadFeedSummary(storeId: string) {
  try {
    const inventory = await loadKarivXmlInventory(supabaseAdmin, storeId);
    const limit = karivGmcQuotaThreshold();
    const counts = Object.fromEntries(KARIV_XML_LOCALES.map(locale => {
      const count = selectKarivXmlOffers(inventory, locale).size;
      return [locale, count <= limit ? count : undefined];
    }));
    return { inventory, counts };
  } catch {
    return null;
  }
}

function KarivFeedReview({ inventory }: { inventory: Awaited<ReturnType<typeof loadKarivXmlInventory>> }) {
  return <section className="mt-6 space-y-3">
    <h2 className="text-lg font-semibold">German listing checks</h2>
    <p>{inventory.products.length} active listings reviewed. {inventory.offers.size} pass the shared checks. {inventory.corrections.length} require attention.</p>
    {Object.keys(inventory.skipped).length > 0 && <p className="text-sm text-muted-foreground">
      First reason for exclusion · {Object.entries(inventory.skipped).map(([reason, count]) => `${reason.replaceAll("_", " ")} (${count})`).join(", ")}.
    </p>}
    {inventory.corrections.length > 0 && <div className="overflow-x-auto"><table className="w-full min-w-[32rem] text-left text-sm"><thead><tr><th>Watch</th><th>Feed status</th><th>Review</th></tr></thead>
      <tbody>{inventory.corrections.map(row => <tr key={row.id} className="border-t align-top">
        <td className="py-2 pr-3"><Link className="underline" href={`/dashboard/products/${encodeURIComponent(row.id)}/edit`}>{row.title}</Link></td>
        <td className="py-2 pr-3">{row.excluded ? "Excluded" : "Included"}</td>
        <td className="py-2">{row.fields.map(key => correctionLabels[key] || key).join(". ")}</td>
      </tr>)}</tbody></table></div>}
  </section>;
}

export default async function XmlFeedUrlsPage({ searchParams }: { searchParams: Promise<{ review?: string }> }) {
  const store = await getCurrentStore();
  if (!isKarivMerchantStore(store)) {
    return (
      <div>
        <h1 className="text-2xl font-semibold">XML Feed URLs</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Copy the product feed address for each configured market and language.
        </p>
        <SettingsForm store={store} section="xml-feed-urls" />
      </div>
    );
  }

  const { mode } = karivFeedAccount();
  const germanyEnabled = getMerchantFeedMarkets(store).includes("DE");
  const review = (await searchParams).review === "1";
  const summary = germanyEnabled ? await loadFeedSummary(store.id) : null;

  return (
    <div className="max-w-5xl space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">XML Feed URLs</h1>
          <p className="mt-1 text-sm text-foreground/75">24kariv.com · Google Merchant Center</p>
        </div>
        <Link className="inline-flex min-h-11 items-center rounded-lg border bg-card px-4 text-sm font-medium text-primary hover:bg-accent"
          href="/dashboard/market/google-merchant-center#api-data-source">
          Merchant API settings
        </Link>
      </header>
      {germanyEnabled && mode !== "single-seller" && (
        <div className="rounded-xl border border-primary/20 bg-primary/5 px-4 py-3 text-sm leading-6">
          <p className="font-semibold">Marketplace XML feeds</p>
          <p>Each offer includes a seller ID. Use a Google-approved multi-seller account for these feeds.{" "}
            <a href="https://support.google.com/merchants/answer/15108683" className="font-medium underline underline-offset-2">Google’s marketplace guidance</a>
          </p>
          {mode === "standard" && <p>Direct API sync is paused. Google can still fetch products from any XML URL connected to Merchant Center.</p>}
        </div>
      )}
      {germanyEnabled ? (
        <section id="xml-feed-urls" className="overflow-hidden rounded-xl border bg-card shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-4 sm:px-5">
            <h2 className="font-semibold">Product feeds by language</h2>
            <p className="text-sm text-foreground/75">Delivery market · Germany (DE) · EUR</p>
          </div>
          {!summary && <p role="alert" className="px-4 py-3 text-sm text-destructive">Could not verify the catalog or dealer checkout status. Refresh to retry.</p>}
          {summary && Object.values(summary.counts).includes(undefined) && (
            <p role="alert" className="px-4 py-3 text-sm text-destructive">Some feeds exceed the configured product limit. Review the limit before scheduling them.</p>
          )}
          <KarivXmlFeeds storeId={store.id} counts={summary?.counts ?? {}} />
          <div className="space-y-1 border-t bg-muted/30 px-3 py-4 text-sm leading-6 text-foreground/80 sm:px-5">
            <p>Counts show eligible watches in each language. A watch may be missing if its product details cannot be translated.</p>
            <p>Check the XML before scheduling a feed in Merchant Center. Choose the matching language and skip empty feeds.</p>
            <p className="font-medium text-foreground">For the same German offers, use either the API or the German XML feed to avoid duplicates.</p>
          </div>
        </section>
      ) : (
        <p className="rounded-xl border bg-card p-4 text-sm">
          Enable Germany in <Link className="font-medium text-primary underline" href="/dashboard/market/delivery-markets">Delivery Markets</Link> to view these feeds.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className="text-foreground/75">Merchant Center account mode · {mode}</p>
        {summary && <Link className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4"
          href={review ? "/dashboard/market/xml-feed-urls" : "?review=1"}>
          {review ? "Hide listing checks" : "Check German feed readiness"}
        </Link>}
      </div>
      {review && summary && <KarivFeedReview inventory={summary.inventory} />}
    </div>
  );
}

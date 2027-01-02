import Link from "next/link";
import { notFound } from "next/navigation";
import { getCurrentStore } from "@/lib/get-current-store";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { getMerchantFeedMarkets, isKarivMerchantStore, KARIV_XML_LOCALES } from "@/lib/merchant-locales";
import { loadKarivXmlInventory } from "@/lib/kariv-feed-inventory";
import { selectKarivXmlOffers } from "@/lib/kariv-xml-copy";
import { KarivXmlFeeds } from "../xml-feed-urls/kariv-xml-feeds";

export const dynamic = "force-dynamic";

async function loadSummary(storeId: string) {
  try {
    const inventory = await loadKarivXmlInventory(supabaseAdmin, storeId);
    const counts = Object.fromEntries(KARIV_XML_LOCALES.map(locale =>
      [locale, selectKarivXmlOffers(inventory, locale).size]));
    return { counts, total: inventory.products.length };
  } catch {
    return null;
  }
}

export default async function FacebookCatalogPage() {
  const store = await getCurrentStore();
  if (!isKarivMerchantStore(store)) notFound();
  const enabled = getMerchantFeedMarkets(store).includes("DE");
  const summary = enabled ? await loadSummary(store.id) : null;
  return (
    <div className="mx-auto max-w-5xl space-y-5 pb-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Facebook &amp; Instagram</h1>
          <p className="mt-1 text-sm text-foreground/75">24kariv.com · Meta catalog ads</p>
        </div>
        <a className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[#1259c3] px-4 text-sm font-medium text-white hover:bg-[#0e489f]"
          href="https://business.facebook.com/commerce/878646781880321/data_sources/?business_id=2128267981111900"
          target="_blank" rel="noopener noreferrer">Open Commerce Manager
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M14 4h6v6M20 4 9 15M10 5H4v15h15v-6" />
          </svg>
        </a>
      </header>
      {!enabled ? (
        <p role="alert">Enable Germany in <Link className="underline" href="/dashboard/market/delivery-markets">Delivery Markets</Link> to publish these feeds.</p>
      ) : <>
        <section className="overflow-hidden rounded-xl border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b px-4 py-4 sm:px-5">
            <div>
              <h2 className="font-semibold">Czech catalog</h2>
              {summary ? <p className="mt-1 text-sm text-foreground/75">
                <strong className="text-foreground tabular-nums">{summary.counts.cs} of {summary.total}</strong> active listings are in the Czech feed.
              </p> : <p role="alert" className="mt-1 text-sm text-destructive">Could not verify the catalog. Refresh to try again.</p>}
            </div>
            <span className="rounded-lg bg-muted px-3 py-2 text-sm font-medium">EUR · Delivery to Germany only</span>
          </div>
          <div className="space-y-1 px-4 py-3 text-sm leading-6 sm:px-5">
            <p>Use the Czech URL as the primary feed. The other languages share the same product IDs.</p>
            <p className="text-foreground/75">ECOM shows current inventory. Check Commerce Manager for the last import and ad eligibility.</p>
          </div>
        </section>
        <section className="overflow-hidden rounded-xl border bg-card shadow-sm">
          <div className="border-b px-4 py-3 sm:px-5">
            <h2 className="font-semibold">Meta product feeds</h2>
          </div>
          <KarivXmlFeeds storeId={store.id} counts={summary?.counts ?? {}} destination="meta" />
        </section>
        <details className="rounded-xl border bg-card px-4 py-3 text-sm leading-6 sm:px-5">
          <summary className="cursor-pointer font-medium">How to schedule updates in Commerce Manager</summary>
          <ol className="mt-3 list-decimal space-y-1 pl-5 text-foreground/80">
            <li>Copy the Czech URL. In the Kariv catalog, open Data sources and choose a data feed by URL.</li>
            <li>Choose Czech and EUR. Schedule a recurring replacement so sold watches drop out of the catalog.</li>
            <li>Review the import before advertising. Use language feeds for translations to avoid overwriting the primary feed.</li>
          </ol>
        </details>
        <Link className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4"
          href="/dashboard/market/xml-feed-urls?review=1">Review inventory exclusions</Link>
      </>}
    </div>
  );
}

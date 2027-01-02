import { auth } from "@clerk/nextjs/server";
import { readMarkets } from "@/lib/kariv-meta-settings";
import { MarketManager } from "./market-manager";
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
    const byLocale = KARIV_XML_LOCALES.map(locale => [locale, selectKarivXmlOffers(inventory, locale)] as const);
    const primary = byLocale.find(([code]) => code === "cs")![1];
    const counts = Object.fromEntries(byLocale.map(([code, items]) => [code, items.size]));
    const matched = Object.fromEntries(byLocale.map(([code, items]) =>
      [code, Array.from(primary.keys()).filter(id => items.has(id)).length]));
    return { counts, matched, total: inventory.products.length };
  } catch {
    return null;
  }
}

export default async function FacebookCatalogPage() {
  const store = await getCurrentStore();
  if (!isKarivMerchantStore(store)) notFound();
  const enabled = getMerchantFeedMarkets(store).includes("DE");
  const [summary, settings, session] = await Promise.all([
    enabled ? loadSummary(store.id) : null,
    enabled ? readMarkets().catch(() => null) : null,
    auth(),
  ]);
  return (
    <div className="mx-auto max-w-5xl space-y-5 pb-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Facebook &amp; Instagram</h1>
          <p className="mt-1 text-sm text-foreground/75">24kariv.com · 24Kriv · Catalog ads</p>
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
          <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-5">
            <div>
              <h2 className="font-semibold">Primary feed · Czech</h2>
              {summary ? <p className="mt-1 text-sm text-foreground/75">
                <strong className="text-foreground tabular-nums">{summary.counts.cs} of {summary.total}</strong> active listings are in the Czech feed.{" "}
                <a className="whitespace-nowrap text-primary underline underline-offset-2" target="_blank" rel="noopener noreferrer"
                  href="https://business.facebook.com/commerce/878646781880321/data_sources/2599781193846449/?business_id=2128267981111900">Primary import report</a>
              </p> : <p role="alert" className="mt-1 text-sm text-destructive">Could not verify the catalog. Refresh to try again.</p>}
            </div>
            <span className="rounded-lg bg-muted px-3 py-2 text-sm font-medium">EUR · Free insured delivery to 6 countries</span>
          </div>
        </section>
        {settings ? <MarketManager storeId={store.id} initial={settings} counts={summary?.matched ?? {}}
          canEdit={!!session.userId && session.userId === store.owner_user_id} /> :
          <p className="rounded-xl border p-4 text-sm" role="alert">Market settings are unavailable. Refresh to try again. The primary XML feed is independent.</p>}
        <details className="overflow-hidden rounded-xl border bg-card shadow-sm">
          <summary className="cursor-pointer px-5 py-4 font-semibold">Full XML feeds · 5 languages</summary>
          <p className="px-5 pb-4 text-sm text-muted-foreground">The scheduled Czech XML supplies the inventory. Keep its existing DE parameter for all six markets. Use the country and language files above to localize the same watches. Adding a second full feed can overwrite products.</p>
          <KarivXmlFeeds storeId={store.id} counts={summary?.counts ?? {}} destination="meta" />
        </details>
        <Link className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4"
          href="/dashboard/market/xml-feed-urls?review=1">Review inventory exclusions</Link>
      </>}
    </div>
  );
}

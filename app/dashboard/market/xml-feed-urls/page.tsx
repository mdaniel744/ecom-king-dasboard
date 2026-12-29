import { getCurrentStore } from "@/lib/get-current-store";
import { SettingsForm } from "@/app/dashboard/settings/settings-form";
import { isKarivMerchantStore } from "@/lib/merchant-locales";
import { loadKarivFeedInventory } from "@/lib/kariv-feed-inventory";
import { karivFeedAccount } from "@/lib/kariv-feed-account";
import { supabaseAdmin } from "@/lib/supabase-admin";
import Link from "next/link";

const correctionLabels: Record<string, string> = {
  color: "Enter the watch or dial color", age_group: "Confirm the age group", gender: "Confirm the intended gender",
  checkout_unavailable: "Verify dealer approval and confirm that customers can place an order by invoice", invalid_gtin: "Verify the manufacturer's GTIN",
  seller_identity: "Verify the registered dealer name and correct the approved application",
  account_unconfirmed: "Confirm the marketplace account type and seller mapping before enabling exports",
  copy_review: "Check the product reference, price, description and specifications with the dealer",
  verify_mpn: "Verify the manufacturer's part number", verify_identifiers: "Check manufacturer identifiers",
};

async function KarivFeedReview({ storeId }: { storeId: string }) {
  let inventory;
  try {
    inventory = await loadKarivFeedInventory(supabaseAdmin, storeId);
  } catch {
    return <p role="alert">The catalog or dealer invoice checkout status could not be verified. Check the ECOM server logs and retry.</p>;
  }
  return <section className="mt-6 space-y-3">
    <h2 className="text-lg font-semibold">German feed readiness</h2>
    <p>{inventory.products.length} active listings reviewed. {inventory.offers.size} meet the feed checks. {inventory.corrections.length} require attention.</p>
    {Object.keys(inventory.skipped).length > 0 && <p className="text-sm text-muted-foreground">
      Excluded by first reason: {Object.entries(inventory.skipped).map(([reason, count]) => `${reason.replaceAll("_", " ")} (${count})`).join(", ")}.
    </p>}
    {inventory.corrections.length > 0 && <table className="w-full text-left text-sm"><thead><tr><th>Watch</th><th>Feed status</th><th>Review</th></tr></thead>
      <tbody>{inventory.corrections.map(row => <tr key={row.id} className="border-t align-top">
        <td className="py-2 pr-3"><Link className="underline" href={`/dashboard/products/${encodeURIComponent(row.id)}/edit`}>{row.title}</Link></td>
        <td className="py-2 pr-3">{row.excluded ? "Excluded" : "Included"}</td>
        <td className="py-2">{row.fields.map(key => correctionLabels[key] || key).join(". ")}</td>
      </tr>)}</tbody></table>}
  </section>;
}

export default async function XmlFeedUrlsPage({ searchParams }: { searchParams: Promise<{ review?: string }> }) {
  const store = await getCurrentStore();
  const kariv = isKarivMerchantStore(store);
  const mode = kariv ? karivFeedAccount().mode : null;

  return (
    <div>
      <h1 className="text-2xl font-semibold">XML Feed URLs</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {isKarivMerchantStore(store)
          ? "Use this feed to list Kariv watches in German on Google Shopping in Germany."
          : "Copy the product feed address for each configured market and language."}
      </p>

      {kariv && <Link className="mt-3 inline-block text-sm font-medium underline underline-offset-4"
        href="/dashboard/market/google-merchant-center#api-data-source">
        Set up a Google Merchant API data source
      </Link>}
      <SettingsForm store={store} section="xml-feed-urls" />
      {kariv && <div className="mt-4 space-y-2">
        <p>Merchant Center account mode: {mode}.</p>
        {mode === "standard" && <p className="text-sm">
          Exports are paused. Confirm the approved seller structure with Google before configuring a single-seller or multi-seller account.{" "}
          <a className="underline" href="https://support.google.com/merchants/answer/15108683">Google’s marketplace account guidance</a>
        </p>}
        <Link className="underline" href="?review=1">Check German feed readiness</Link>
        {(await searchParams).review === "1" && <KarivFeedReview storeId={store.id} />}
      </div>}
    </div>
  );
}

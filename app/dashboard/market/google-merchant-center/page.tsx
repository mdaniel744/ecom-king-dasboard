import { getCurrentStore } from "@/lib/get-current-store";
import { SettingsForm } from "@/app/dashboard/settings/settings-form";
import { isKarivMerchantStore } from "@/lib/merchant-locales";
import { karivFeedAccount } from "@/lib/kariv-feed-account";
import Link from "next/link";
import { KarivMerchantSource } from "./kariv-merchant-source";

export default async function GoogleMerchantCenterPage() {
  const store = await getCurrentStore();
  const kariv = isKarivMerchantStore(store);

  return (
    <div>
      <h1 className="text-2xl font-semibold">Google Merchant Center</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {kariv
          ? "Review and sync German watch listings with your Google Merchant API data source."
          : "Connect Merchant Center, manage translations, and choose which languages are pushed to Google."}
      </p>

      {kariv && karivFeedAccount().mode === "standard" && (
        <p className="mt-3 max-w-3xl rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          Direct API sync is paused until the marketplace seller setup is confirmed. You can still prepare and review the XML feeds.{" "}
          <Link className="underline" href="/dashboard/market/xml-feed-urls">View XML feeds</Link>
        </p>
      )}
      {kariv && <KarivMerchantSource key={store.id} store={{
        id: store.id,
        google_merchant_id: store.google_merchant_id,
        google_merchant_datasource_id: store.google_merchant_datasource_id,
      }} />}
      <SettingsForm store={store} section="google-merchant-center" />
    </div>
  );
}

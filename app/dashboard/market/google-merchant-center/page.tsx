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
          ? "Set up your API data source, copy the German XML feed URL and manage product languages."
          : "Connect Merchant Center, manage translations, and choose which languages are pushed to Google."}
      </p>

      {kariv && <KarivMerchantSource key={store.id} store={{
        id: store.id,
        google_merchant_id: store.google_merchant_id,
        google_merchant_datasource_id: store.google_merchant_datasource_id,
      }} />}
      {kariv && karivFeedAccount().mode === "standard" && (
        <p className="mt-3 max-w-3xl text-sm text-muted-foreground">
          Product exports are paused until the marketplace seller setup is confirmed.{" "}
          <Link className="underline" href="/dashboard/market/xml-feed-urls">Review feed settings</Link>
        </p>
      )}
      <SettingsForm store={store} section="google-merchant-center" />
    </div>
  );
}

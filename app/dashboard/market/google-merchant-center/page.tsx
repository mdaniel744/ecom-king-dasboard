import { getCurrentStore } from "@/lib/get-current-store";
import { SettingsForm } from "@/app/dashboard/settings/settings-form";
import { isKarivMerchantStore } from "@/lib/merchant-locales";

export default async function GoogleMerchantCenterPage() {
  const store = await getCurrentStore();

  return (
    <div>
      <h1 className="text-2xl font-semibold">Google Merchant Center</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {isKarivMerchantStore(store)
          ? "Set up Kariv’s German XML feed and manage the languages used to write and translate product listings."
          : "Connect Merchant Center, manage translations, and choose which languages are pushed to Google."}
      </p>

      <SettingsForm store={store} section="google-merchant-center" />
    </div>
  );
}

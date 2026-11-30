import type { Store } from "@/lib/types";
import { KARIV_GLAMOUR_STORE_ID } from "./tenant-ids.js";

// Curated subsets of Google Merchant's supported content languages and
// target countries (feed labels). Not exhaustive — Google supports more —
// but covers the common ones. Add more here if a store needs one we're
// missing rather than switching this back to free text.

export const CONTENT_LANGUAGE_OPTIONS = [
  { value: "en", label: "English (en)" },
  { value: "de", label: "German (de)" },
  { value: "fr", label: "French (fr)" },
  { value: "es", label: "Spanish (es)" },
  { value: "it", label: "Italian (it)" },
  { value: "nl", label: "Dutch (nl)" },
  { value: "pt", label: "Portuguese (pt)" },
  { value: "pl", label: "Polish (pl)" },
  { value: "sv", label: "Swedish (sv)" },
  { value: "da", label: "Danish (da)" },
  { value: "no", label: "Norwegian (no)" },
  { value: "fi", label: "Finnish (fi)" },
  { value: "cs", label: "Czech (cs)" },
  { value: "ja", label: "Japanese (ja)" },
  { value: "zh", label: "Chinese (zh)" },
  { value: "ko", label: "Korean (ko)" },
  { value: "ar", label: "Arabic (ar)" },
  { value: "tr", label: "Turkish (tr)" },
];

export const FEED_LABEL_OPTIONS = [
  { value: "US", label: "United States (US)" },
  { value: "GB", label: "United Kingdom (GB)" },
  { value: "DE", label: "Germany (DE)" },
  { value: "FR", label: "France (FR)" },
  { value: "ES", label: "Spain (ES)" },
  { value: "IT", label: "Italy (IT)" },
  { value: "NL", label: "Netherlands (NL)" },
  { value: "PT", label: "Portugal (PT)" },
  { value: "PL", label: "Poland (PL)" },
  { value: "SE", label: "Sweden (SE)" },
  { value: "DK", label: "Denmark (DK)" },
  { value: "NO", label: "Norway (NO)" },
  { value: "FI", label: "Finland (FI)" },
  { value: "CZ", label: "Czech Republic (CZ)" },
  { value: "JP", label: "Japan (JP)" },
  { value: "CN", label: "China (CN)" },
  { value: "KR", label: "South Korea (KR)" },
  { value: "AE", label: "United Arab Emirates (AE)" },
  { value: "TR", label: "Turkey (TR)" },
  { value: "CA", label: "Canada (CA)" },
  { value: "AU", label: "Australia (AU)" },
];

export const DEFAULT_MARKET_CURRENCIES: Record<string, string> = {
  US: "USD",
  GB: "GBP",
  DE: "EUR",
  FR: "EUR",
  ES: "EUR",
  IT: "EUR",
  NL: "EUR",
  PT: "EUR",
  PL: "PLN",
  SE: "SEK",
  DK: "DKK",
  NO: "NOK",
  FI: "EUR",
  CZ: "CZK",
  JP: "JPY",
  CN: "CNY",
  KR: "KRW",
  AE: "AED",
  TR: "TRY",
  CA: "CAD",
  AU: "AUD",
};

export const DEFAULT_MARKET_LOCALES: Record<string, string> = {
  US: "en",
  GB: "en",
  DE: "de",
  FR: "fr",
  ES: "es",
  IT: "it",
  NL: "nl",
  PT: "pt",
  PL: "pl",
  SE: "sv",
  DK: "da",
  NO: "no",
  FI: "fi",
  CZ: "cs",
  JP: "ja",
  CN: "zh",
  KR: "ko",
  AE: "ar",
  TR: "tr",
  CA: "en",
  AU: "en",
};

export function defaultCurrencyForMarket(market: string): string {
  return DEFAULT_MARKET_CURRENCIES[market] ?? "USD";
}

export function defaultLocaleForMarket(
  market: string,
  availableLocales: string[]
): string | null {
  const locale = DEFAULT_MARKET_LOCALES[market];
  return locale && availableLocales.includes(locale) ? locale : null;
}

type LocaleMarketStore = Pick<
  Store,
  | "google_content_language"
  | "google_feed_label"
  | "google_feed_labels"
  | "locale_markets"
>;

type StoreMarkets = Pick<Store, "google_feed_label" | "google_feed_labels">;

export function getStoreMarkets(store: StoreMarkets): string[] {
  return store.google_feed_labels?.length
    ? store.google_feed_labels
    : [store.google_feed_label];
}

/** Resolve a storefront locale (including values such as en-GB) to one of
 * this store's configured delivery markets. An explicit mapping saved in
 * Delivery Markets is what disambiguates a locale for a store with more
 * than one configured market (e.g. Olborg: "de" could mean either DE or PL
 * delivery). A store with exactly one configured market has nothing to
 * disambiguate, so it's used directly even with no mapping saved -- without
 * this, every single-market store's checkout hard-rejects any request that
 * sends an explicit locale until an operator manually fills in Delivery
 * Markets, which real production traffic hit before any single-market store
 * had a reason to configure it (confirmed: Die Containers, Kariv, STF, and
 * HJ all had an empty locale_markets at the time). */
export function resolveStorefrontMarket(
  store: LocaleMarketStore,
  requestedLocale: string
): string | null {
  const locale = requestedLocale.trim().toLowerCase();
  const baseLocale = locale.split("-")[0];
  const markets = getStoreMarkets(store);
  const explicitMarket = store.locale_markets?.[locale] ?? store.locale_markets?.[baseLocale];

  if (explicitMarket && markets.includes(explicitMarket)) return explicitMarket;
  if (markets.length === 1) return markets[0];
  return null;
}

const KARIV_MARKET_BY_LOCALE: Record<string, string> = {
  en: "DE",
  de: "DE",
  cs: "CZ",
};

export function isKarivMerchantStore(store: Pick<Store, "id">): boolean {
  return store.id === KARIV_GLAMOUR_STORE_ID;
}

export function getMerchantFeedLocales(store: Pick<Store, "id">, locales: string[]): string[] {
  return isKarivMerchantStore(store) ? ["de"] : locales;
}

export function getMerchantFeedMarkets(store: StoreMarkets & Pick<Store, "id">): string[] {
  const configured = getStoreMarkets(store);
  if (!isKarivMerchantStore(store)) return configured;
  const germanMarket = KARIV_MARKET_BY_LOCALE.de;
  return configured.includes(germanMarket) ? [germanMarket] : [];
}

/**
 * Resolves the market a public price/checkout request is allowed to use.
 * Kariv is intentionally stricter than the generic multi-tenant behavior:
 * its selected storefront language is the only currency switch. An explicit
 * market cannot turn English or German into CZK, and country/IP data is never
 * consulted here.
 */
export function resolveRequestedStorefrontMarket(
  store: LocaleMarketStore & Pick<Store, "id">,
  requestedLocale?: string,
  requestedMarket?: string
): string | null {
  const markets = getStoreMarkets(store);
  const explicitMarket = requestedMarket?.trim().toUpperCase();

  if (store.id === KARIV_GLAMOUR_STORE_ID) {
    const locale = (requestedLocale || store.google_content_language).trim().toLowerCase().split("-")[0];
    const expectedMarket = KARIV_MARKET_BY_LOCALE[locale];
    if (!expectedMarket || !markets.includes(expectedMarket)) return null;
    if (explicitMarket && explicitMarket !== expectedMarket) return null;
    return expectedMarket;
  }

  if (explicitMarket) return markets.includes(explicitMarket) ? explicitMarket : null;
  if (requestedLocale) return resolveStorefrontMarket(store, requestedLocale);
  return markets[0] ?? null;
}

export type MarketPricingSetting = {
  market: string;
  currency: string;
  vatRate: number;
};

export function getStoreMarketPricing(
  store: Pick<Store, "google_feed_label" | "google_feed_labels" | "market_currencies" | "vat_rates">
): MarketPricingSetting[] {
  const markets = store.google_feed_labels?.length
    ? store.google_feed_labels
    : [store.google_feed_label];

  return markets.map((market) => ({
    market,
    currency: store.market_currencies?.[market] ?? defaultCurrencyForMarket(market),
    vatRate: store.vat_rates?.[market] ?? 0,
  }));
}

export function getPrimaryStoreCurrency(
  store: Pick<Store, "google_feed_label" | "google_feed_labels" | "market_currencies" | "vat_rates">
): string {
  return getStoreMarketPricing(store)[0]?.currency ?? "USD";
}

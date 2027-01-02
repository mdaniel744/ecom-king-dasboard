export const marketNames = {
  DE: "Germany", CZ: "Czech Republic", FR: "France", ES: "Spain", AT: "Austria", CH: "Switzerland",
} as const;
export type Market = keyof typeof marketNames;
export const markets = Object.keys(marketNames) as Market[];
export const languageNames = { de: "German", cs: "Czech", fr: "French", es: "Spanish", en: "English" };
export type Locale = keyof typeof languageNames;

export const choices: Record<Market, Locale[]> = {
  DE: ["de","en"], CZ: ["cs","en"], FR: ["fr","en"], ES: ["es","en"], AT: ["de","en"], CH: ["de","fr","en"],
};

export type MarketConfig = {
  locale: Locale;
  enabled: boolean;
  currency: "EUR" | "CHF" | "CZK";
  source: string;
  revision: string;
};

export function isMarket(code: unknown): code is Market {
  return typeof code === "string" && Object.hasOwn(marketNames, code);
}
export function isLocale(code: unknown): code is Locale {
  return typeof code === "string" && Object.hasOwn(languageNames, code);
}

export function newMarket(market: Market): MarketConfig {
  return { locale: choices[market][0], enabled: false, currency: "EUR", source: "", revision: "" };
}

export function validMarket(market: Market, value: unknown): value is MarketConfig {
  if (!isMarket(market) || !value || typeof value !== "object") return false;
  const v = value as Partial<MarketConfig>;
  return isLocale(v.locale) && choices[market].includes(v.locale) &&
    typeof v.enabled === "boolean" && (!v.enabled || v.currency === "EUR") &&
    (v.currency === "EUR" || (market === "CH" && v.currency === "CHF") || (market === "CZ" && v.currency === "CZK")) &&
    typeof v.source === "string" && /^(?:[1-9][0-9]{4,23})?$/.test(v.source) &&
    typeof v.revision === "string" && (v.revision === "" || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v.revision));
}

export function canSell(market: Market, feedEnabled: boolean, setting: MarketConfig) {
  return feedEnabled && validMarket(market, setting) && setting.enabled && setting.currency === "EUR";
}

export const metaSources = "https://business.facebook.com/commerce/878646781880321/data_sources/";
export const metaBusiness = "?business_id=2128267981111900";
export function metaUrl(storeId: string, type: "country" | "language", code: Market | Locale) {
  return "https://mycontainergmbh.com/api/feeds/" + storeId + "/meta.csv?type=" + type +
    (type === "country" ? "&market=" : "&locale=") + code;
}

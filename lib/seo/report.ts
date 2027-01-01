import type { OrderTotal } from "./orders";
import type { AnalyticsRow } from "./analytics-model";
import type { inspectPages, loadSearch } from "./search";
import type { sitemapInventory } from "./sitemaps";

type Search = Awaited<ReturnType<typeof loadSearch>>;
export type Inspection = { at: string; rows: Awaited<ReturnType<typeof inspectPages>> };
export type Report = {
  asOf: string;
  yesterday: string;
  search: Search | null;
  orders: OrderTotal[] | null;
  analytics: AnalyticsRow[] | null;
  inventory: Awaited<ReturnType<typeof sitemapInventory>> | null;
  email: string | null;
  searchQuotaProject: string | null;
  searchError: string | null;
  analyticsError: string | null;
  home: Inspection | null;
};
export const languages = { de: "German", en: "English", cs: "Czech", fr: "French", es: "Spanish" };
export function urlsFor(path: string) {
  return Object.keys(languages).map(code => "https://24kariv.com" +
    (code === "de" ? path : "/" + code + (path === "/" ? "" : path)));
}
export function shift(day: string, amount: number) {
  return new Date(Date.parse(day) + amount * 86400000).toISOString().slice(0, 10);
}
export function countryName(code: string) {
  if (code === "ZZ") return "Unknown country";
  return new Intl.DisplayNames(["en"], { type: "region" }).of(code) || code;
}
type Bucket = {
  clicks: number; impressions: number; rankSum: number; orders: number; paid: number;
  money: Record<string, number>; sessions: number; purchases: number; converted: number | null;
};
const empty = (): Bucket => ({
  clicks: 0, impressions: 0, rankSum: 0, orders: 0, paid: 0, money: {},
  sessions: 0, purchases: 0, converted: 0,
});
export function metrics(row: Bucket) {
  return { ...row,
    ctr: row.impressions ? row.clicks / row.impressions : null,
    position: row.impressions ? row.rankSum / row.impressions : null,
    rate: row.sessions && row.converted !== null ? row.converted / row.sessions : null,
  };
}

export function summarize(data: Report, end: string, days: number, country = "") {
  const countryMap = new Map<string, Bucket>();
  const daily = Array.from({ length: days }, (_, i) => ({
    date: shift(end, i + 1 - days), stats: empty(),
  }));
  const byDay = new Map(daily.map(row => [row.date, row.stats]));
  const total = empty();
  function add(row: { country: string; date: string }, accumulate: (b: Bucket) => void) {
    const d = byDay.get(row.date);
    if (!d || country && country !== row.country) return;
    if (!countryMap.has(row.country)) countryMap.set(row.country, empty());
    [countryMap.get(row.country)!, d, total].forEach(accumulate);
  }
  for (const row of data.search?.rows ?? []) add(row, b => {
    b.clicks += row.clicks;
    b.impressions += row.impressions;
    b.rankSum += row.position * row.impressions;
  });
  for (const row of data.orders ?? []) add(row, b => {
    b.orders += row.orders;
    b.paid += row.paid;
    b.money[row.currency] = ((b.money[row.currency] ?? 0) + Math.round(row.value * 100));
  });
  for (const row of data.analytics ?? []) add(row, b => {
    b.sessions += row.sessions;
    b.purchases += row.purchases;
    b.converted = row.converted == null || b.converted == null ? null : b.converted + row.converted;
  });
  return {
    start: daily[0].date, end, total: metrics(total),
    daily: daily.map(row => ({ date: row.date, ...metrics(row.stats) })),
    countries: [...countryMap].map(([code, b]) => ({ code, name: countryName(code), ...metrics(b) })),
  };
}
export type Summary = ReturnType<typeof summarize>;

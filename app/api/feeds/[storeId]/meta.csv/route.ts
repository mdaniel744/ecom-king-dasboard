import { supabaseAdmin } from "@/lib/supabase-admin";
import { KARIV_GLAMOUR_STORE_ID } from "@/lib/tenant-ids";
import { loadKarivXmlInventory } from "@/lib/kariv-feed-inventory";
import { getMerchantFeedMarkets } from "@/lib/merchant-locales";
import { buildMetaOverrides } from "@/lib/kariv-meta-overrides";
import { readMarket } from "@/lib/kariv-meta-settings";
import { canSell, isMarket, isLocale } from "@/lib/kariv-meta-markets";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex" };

export async function GET(request: Request, { params }: { params: Promise<{ storeId: string }> }) {
  const { storeId } = await params;
  if (storeId !== KARIV_GLAMOUR_STORE_ID) return new Response("Unknown catalog.", { status: 404, headers });
  const q = new URL(request.url).searchParams;
  const type = q.get("type");
  const code = q.get("market");
  const language = q.get("locale");
  if (q.size !== 2 || !((type === "country" && isMarket(code)) || (type === "language" && isLocale(language)))) {
    return new Response("Choose a country or a language.", { status: 400, headers });
  }
  try {
    const { data, error } = await supabaseAdmin.from("stores")
      .select("id,google_feed_labels,google_feed_label").eq("id", storeId).maybeSingle();
    if (error || !data) throw new Error("Store unavailable.");
    const checkout = getMerchantFeedMarkets(data).includes("DE");
    const market = isMarket(code) ? code : "DE";
    const settings = type === "country" ? await readMarket(market) : null;
    const locale = isLocale(language) ? language : settings?.locale;
    if (!isLocale(locale)) throw new Error("Missing language.");
    const enabled = !!settings && canSell(market, checkout, settings);
    const inventory = await loadKarivXmlInventory(supabaseAdmin, storeId);
    const result = buildMetaOverrides(inventory, market, type, locale, enabled);
    return new Response(result.csv, { headers: {
      ...headers, "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="24kariv-' + type + '-' + (type === "country" ? market : locale) + '.csv"',
      "X-Feed-Items": String(result.count), "X-Feed-Missing": String(result.missing),
      "X-Feed-State": type === "language" ? "translation" : enabled ? "enabled" : "held",
      "Content-Language": locale,
    } });
  } catch {
    return new Response("Feed temporarily unavailable.", { status: 503, headers: { ...headers, "Retry-After": "60" } });
  }
}

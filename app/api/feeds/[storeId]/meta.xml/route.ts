import { supabaseAdmin } from "@/lib/supabase-admin";
import { KARIV_GLAMOUR_STORE_ID } from "@/lib/tenant-ids";
import { loadKarivXmlInventory } from "@/lib/kariv-feed-inventory";
import { selectKarivXmlOffers } from "@/lib/kariv-xml-copy";
import { karivProductUrl } from "@/lib/kariv-product-url";
import { metaDelivery } from "@/lib/kariv-meta-overrides";
import { getMerchantFeedMarkets, KARIV_XML_LOCALES } from "@/lib/merchant-locales";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const editions: Record<(typeof KARIV_XML_LOCALES)[number], string> = {
  cs: "Náramkové hodinky", de: "Armbanduhren", en: "Wristwatches", fr: "Montres-bracelets", es: "Relojes de pulsera",
};

function field(key: string, value: string | null | undefined, max = Infinity) {
  if (!value) return "";
  const clean = value.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "").trim();
  if (!clean) return "";
  const escaped = Array.from(clean).slice(0, max).join("").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<g:${key}>${escaped}</g:${key}>`;
}

export async function GET(request: Request, { params }: { params: Promise<{ storeId: string }> }) {
  const { storeId } = await params;
  if (storeId.toLowerCase() !== KARIV_GLAMOUR_STORE_ID) {
    return new Response("Unknown catalog.", { status: 404, headers });
  }
  const query = new URL(request.url).searchParams;
  const locale = query.get("locale") ?? "de";
  // Retain the scheduled primary URL. Country-specific availability uses the CSV overrides.
  if (!Object.hasOwn(editions, locale) || (query.get("market") ?? "DE") !== "DE" ||
      query.getAll("locale").length > 1 || query.getAll("market").length > 1) {
    return new Response("Unsupported catalog language or delivery market.", { status: 400, headers });
  }

  try {
    const { data: store, error } = await supabaseAdmin.from("stores")
      .select("id, google_feed_labels, google_feed_label").eq("id", KARIV_GLAMOUR_STORE_ID).maybeSingle();
    if (error) throw error;
    if (!store || !getMerchantFeedMarkets(store).includes("DE")) {
      return new Response("Delivery unavailable.", { status: 400, headers });
    }

    const inventory = await loadKarivXmlInventory(supabaseAdmin, KARIV_GLAMOUR_STORE_ID);
    const offers = selectKarivXmlOffers(inventory, locale);
    const home = "https://24kariv.com/" + (locale === "de" ? "" : locale);
    const category = editions[locale as keyof typeof editions];
    const delivery = metaDelivery[locale as keyof typeof metaDelivery];
    const items = Array.from(offers.values(), ({ product, text, apparel, identifiers }) => {
      const base = karivProductUrl(product, text.slug);
      const url = locale === "de" ? base : home + new URL(base).pathname;
      const price = product.price!.toFixed(2);
      const sale = product.sale_price?.toFixed(2);
      const brand = inventory.brands.get(product.brand_id || "") || product.brand;
      // Meta expects ordinary title and description fields even for an offer
      // that uses Google's structured text tags. Never serialize the dealer record.
      const fields = [
        field("id", product.id),
        field("title", text.name, 200),
        field("description", Array.from(text.description).slice(0, 5000 - delivery.length - 1).join("").trimEnd() + " " + delivery, 5000),
        field("link", url),
        field("image_link", product.images[0]),
        field("availability", "in stock"),
        field("condition", product.condition),
        field("price", price + " EUR"),
        sale && Number(sale) > 0 && Number(sale) < Number(price) ? field("sale_price", sale + " EUR") : "",
        field("brand", brand),
        field("gtin", identifiers.gtin),
        field("mpn", identifiers.mpn),
        field("product_type", category),
        field("google_product_category", "201"),
        field("color", apparel.color),
        field("material", apparel.material),
        field("gender", apparel.gender),
        field("age_group", apparel.age_group),
        ...product.images.slice(1, 10).map(image => field("additional_image_link", image)),
      ];
      return "<item>\n" + fields.filter(Boolean).join("\n") + "\n</item>";
    });
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
<channel>
<title>24Kariv · ${category}</title>
<link>${home}</link>
<language>${locale}</language>
<description>Kariv Glamour · ${category}</description>
${items.join("\n")}
</channel>
</rss>`;
    return new Response(xml, { headers: { ...headers, "Content-Type": "application/xml; charset=utf-8", "Content-Language": locale } });
  } catch {
    // A partial snapshot could remove valid watches from a scheduled replacement.
    return new Response("Catalog temporarily unavailable.", { status: 503, headers: { ...headers, "Retry-After": "60" } });
  }
}

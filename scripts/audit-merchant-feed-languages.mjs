// Verify Kariv's German Merchant input text and retirement of saved XML URLs.
import { createClient } from "@supabase/supabase-js";
import { KARIV_GLAMOUR_STORE_ID } from "../lib/tenant-ids.js";
import { stripHtml } from "../lib/html.ts";
import { isKarivEligible } from "../lib/kariv-gmc-policy.ts";
import { selectMerchantTranslation } from "../lib/merchant-translations.ts";

process.loadEnvFile(".env.local");
const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const storeId = KARIV_GLAMOUR_STORE_ID;
const base = process.argv.find((arg) => arg.startsWith("--base="))?.slice(7) || "https://mycontainergmbh.com";
const fields = ["name", "description", "google_title", "google_description", "slug"];

async function allRows(factory) {
  const rows = [];
  for (let from = 0; ; from += 500) {
    const { data, error } = await factory().range(from, from + 499);
    if (error) throw new Error(error.message);
    rows.push(...data);
    if (data.length < 500) return rows;
  }
}
function plain(value) {
  return stripHtml(String(value ?? "")).replace(/\s+/g, " ").trim();
}
const { data: store, error } = await client.from("stores")
  .select("id,name,domain,google_content_language,enabled_locales,google_push_locales,google_feed_labels,product_url_path,product_url_path_overrides,source_locale_has_prefix")
  .eq("id", storeId).single();
if (error) throw new Error(error.message);
const [products, translations] = await Promise.all([
  allRows(() => client.from("products").select("id,name,description,google_title,google_description,short_description,slug,images,status,attributes,stock_quantity")
    .eq("store_id", storeId).eq("status", "active").not("price", "is", null).order("id")),
  allRows(() => client.from("translations").select("entity_id,locale,field_name,value")
    .eq("store_id", storeId).eq("entity_type", "product").eq("locale", "de").in("field_name", fields).order("id")),
]);
const eligible = products.filter((product) => isKarivEligible(product) && product.images?.length);
const byTranslation = new Map(translations.map((row) => [`${row.entity_id}:${row.locale}:${row.field_name}`, row.value]));
console.log(JSON.stringify({ store, eligibleProducts: eligible.length, translationRows: translations.length }));

// Reproduce the current single-query loader, recording only counts/errors.
if (process.argv.includes("--reproduce-old-query")) {
  const old = await client.from("translations").select("entity_id,locale,field_name,value")
    .eq("store_id", storeId).eq("entity_type", "product").in("entity_id", eligible.map((product) => product.id));
  console.log(JSON.stringify({ oldLoader: { status: old.status, returnedRows: old.data?.length, error: old.error?.message?.slice(0, 160) } }));
}

const sourceLocale = store.google_content_language.trim().toLowerCase();
const missingGerman = [];
for (const product of eligible) {
  const localized = new Map(fields.map((field) => [field, plain(byTranslation.get(`${product.id}:de:${field}`))]));
  const source = { ...product, name: plain(product.name), google_title: plain(product.google_title),
    description: plain(product.description), google_description: plain(product.google_description) };
  const text = selectMerchantTranslation(source, sourceLocale, "de", localized);
  if (!text?.name.trim() || !text.description.trim()) missingGerman.push(product.id);
}
console.log(JSON.stringify({ eligible: eligible.length, missingGerman: missingGerman.length,
  ...(process.argv.includes("--details") ? { missingOfferIds: missingGerman } : {}) }));
let verified = missingGerman.length === 0;
for (const query of ["", "?market=DE&locale=en", "?market=DE&locale=de", "?market=CZ&locale=cs"]) {
  const response = await fetch(`${base}/api/feeds/${storeId}/google.xml${query}`, { signal: AbortSignal.timeout(15000) });
  const retired = response.status === 410 && !/<item>/.test(await response.text());
  console.log(JSON.stringify({ query, status: response.status, retired }));
  verified &&= retired;
}
if (process.argv.includes("--verify") && !verified) process.exitCode = 1;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as locales from "../lib/merchant-locales.ts";
import * as ids from "../lib/tenant-ids.js";
import { checkoutInvoiceAmounts } from "../lib/checkout-invoice-amounts.ts";

const require = createRequire(import.meta.url);
function load(path, imports) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  compileFunction(js, ["require", "module", "exports"])((key) => key in imports ? imports[key] : require(key), module, module.exports);
  return module.exports;
}

test("Olborg feed market selection and checkout use the same gross unit prices and one delivery charge", async () => {
  const storeId = ids.OLBORG_STORE_ID;
  const productId = "00000000-0000-4000-9000-000000000001";
  const db = load("../lib/local-demo.ts", { "server-only": {} }).createLocalDemoClient();
  const store = { id: storeId, domain: "olborg.example", google_content_language: "pl", enabled_locales: ["de"],
    google_feed_labels: ["PL", "DE"], locale_markets: { pl: "PL", de: "DE" },
    market_currencies: { PL: "PLN", DE: "EUR" }, vat_rates: { PL: 23, DE: 19 } };
  assert.deepEqual(locales.getMerchantFeedLocales(store, ["pl", "de"], "PL"), ["pl"]);
  assert.deepEqual(locales.getMerchantFeedLocales(store, ["pl", "de"], "DE"), ["de"]);
  assert.deepEqual(locales.getMerchantFeedLocales(store, ["de"], "PL"), []);
  await db.from("stores").insert(store);
  await db.from("products").insert({ id: productId, store_id: storeId, name: "Kontener 20 stóp", slug: "hc",
    status: "active", price: 1980, sale_price: 1860, currency: "EUR", images: [], attributes: {} });
  const now = new Date().toISOString();
  const imports = { "server-only": {}, "next/server": { NextResponse: Response }, "@/lib/tenant-ids": ids,
    "@/lib/kariv-product-url": {}, "@/lib/cnb-rates": {}, "@/lib/kariv-gmc-policy": {}, "@/lib/kariv-transactional-listings": {},
    "@/lib/merchant-locales": locales, "@/lib/rate-limit": { checkRateLimit: () => true },
    "@/lib/supabase-admin": { supabaseAdmin: { from: table => table === "exchange_rate_cache"
      ? { select: () => ({ data: ["EUR", "PLN"].map(currency => ({
        currency, rate: currency === "EUR" ? 1 : 4.4243, observed_at: now.slice(0, 10), fetched_at: now,
      })) }) } : db.from(table) } } };
  imports["@/lib/market-pricing"] = load("../lib/market-pricing.ts", imports);
  imports["@/lib/storefront-submissions"] = load("../lib/storefront-submissions.ts", imports);
  const checkout = load("../app/api/storefront/checkout/[storeId]/route.ts", imports).POST;
  for (const [locale, quantity, gross, total] of [["pl", 1, 10121.91, 11501.91], ["pl", 2, 20243.82, 21623.82], ["de", 1, 2213.4, 2743.4]]) {
    const request = new Request("https://ecom.example", { method: "POST", body: JSON.stringify({
      locale, customerEmail: "customer@example.org", customerName: "Buyer", lineItems: [{ productId, quantity }],
    }) });
    const response = await checkout(request, { params: Promise.resolve({ storeId }) });
    assert.equal(response.status, 201, await response.clone().text());
    const { data: orders } = await db.from("checkout_orders").select("*").eq("store_id", storeId);
    const saved = orders.find(order => order.total_amount === total);
    assert.ok(saved, JSON.stringify(orders.map(order => order.total_amount)));
    assert.equal(saved.line_items[0].source_price, 1860);
    assert.equal(saved.line_items[0].line_total, gross);
    assert.equal(checkoutInvoiceAmounts(saved).total, total);
  }
});

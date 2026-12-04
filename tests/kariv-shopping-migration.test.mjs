import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as locales from "../lib/merchant-locales.ts";
import * as policy from "../lib/kariv-gmc-policy.ts";
import * as urls from "../lib/kariv-product-url.ts";
import * as listings from "../lib/kariv-transactional-listings.ts";
import { KARIV_GLAMOUR_STORE_ID as storeId } from "../lib/tenant-ids.js";

const require = createRequire(import.meta.url);
function load(path, imports) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  compileFunction(js, ["require", "module", "exports"])((key) => key in imports ? imports[key] : require(key), module, module.exports);
  return module.exports;
}

const productId = "6234b321-d967-46c8-840d-83045ffd002a";
async function shop() {
  const db = load("../lib/local-demo.ts", { "server-only": {} }).createLocalDemoClient();
  await db.from("stores").insert({ id: storeId, owner_user_id: "kariv-owner", google_content_language: "en",
    enabled_locales: ["en", "cs"], google_feed_labels: ["DE", "CZ"], market_currencies: { DE: "EUR" }, vat_rates: { DE: 19 } });
  await db.from("dealer_applications").insert({ id: "application", store_id: storeId, dealer_user_id: "dealer",
    company_name: "Uhrenhaus Berlin", created_at: "2026-05-01T12:00:00Z", status: "approved" });
  await db.from("brands").insert({ id: "brand", store_id: storeId, name: "Omega" });
  const watch = { id: productId, store_id: storeId, name: "Watch", slug: "watch", status: "active", stock_quantity: 1,
    dealer_id: "dealer", brand_id: "brand", reference_number: "R123", condition: "used", price: 150, sale_price: 119, currency: "EUR",
    images: ["https://dealer.example/watch.jpg"], attributes: {} };
  await db.from("products").insert(watch);
  const description = "Die Uhr hat ein silbernes Gehäuse und ein blaues Zifferblatt.";
  for (const [field_name, value] of Object.entries({ name: "Blaue Uhr", slug: "blaue-uhr", description })) {
    await db.from("translations").insert({ entity_id: productId, entity_type: "product", store_id: storeId, field_name, locale: "de", value });
  }
  const imports = { "server-only": {}, "next/server": { NextResponse: Response },
    "@/lib/supabase-admin": { supabaseAdmin: db }, "@/lib/rate-limit": { checkRateLimit: () => true },
    "@/lib/merchant-locales": locales, "@/lib/kariv-gmc-policy": policy, "@/lib/kariv-product-url": urls,
    "@/lib/tenant-ids": { KARIV_GLAMOUR_STORE_ID: storeId }, "@/lib/cnb-rates": {},
    "@/lib/kariv-transactional-listings": listings };
  imports["@/lib/market-pricing"] = load("../lib/market-pricing.ts", imports);
  imports["@/lib/storefront-submissions"] = load("../lib/storefront-submissions.ts", imports);
  const checkout = load("../app/api/storefront/checkout/[storeId]/route.ts", imports).POST;
  const inquiry = load("../app/api/storefront/inquiries/[storeId]/route.ts", imports).POST;
  function send(handler, body) {
    return handler(new Request("https://ecom.example", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ storeId }) });
  }
  const buyer = { customerEmail: "kunde@example.org", customerName: "Kunde", deliveryAddress: { country_code: "AT" } };
  return { db, watch, description,
    buy: (overrides = {}) => send(checkout, { ...buyer, lineItems: [{ productId, quantity: 1 }], ...overrides }),
    ask: (overrides = {}) => send(inquiry, { ...buyer, productId, ...overrides }) };
}

test("German checkout and inquiry snapshot the same listing, price, dealer URL and shipment destination", async () => {
  const { db, buy, ask } = await shop();
  const purchase = await buy();
  assert.equal(purchase.status, 201, await purchase.clone().text());
  const { data: [order] } = await db.from("checkout_orders").select("*").eq("store_id", storeId);
  assert.deepEqual([order.locale, order.market, order.currency, order.delivery_address.country_code], ["de", "DE", "EUR", "AT"]);
  assert.deepEqual([order.subtotal, order.tax_amount, order.total_amount], [100, 19, 119]);
  assert.equal(order.line_items[0].product_url, "https://24kariv.com/product/blaue-uhr");
  assert.equal(order.line_items[0].title, "Blaue Uhr");
  assert.equal((await ask({ listedPrice: 1, productUrl: "https://elsewhere.example/" })).status, 201);
  const { data: [request] } = await db.from("inquiries").select("*").eq("store_id", storeId);
  assert.equal(request.product_url, order.line_items[0].product_url);
  assert.equal(request.product_snapshot.listed_price, 119);
});

test("direct submissions reject hidden, ambiguous, out-of-stock, unassigned or unverified products", async () => {
  const { db, watch, description, buy, ask } = await shop();
  assert.equal((await ask({ productId: undefined, productName: "Free text" })).status, 422);
  assert.equal((await buy({ locale: "cs" })).status, 422);
  assert.equal((await buy({ lineItems: [{ productId, quantity: 1 }, { productId, quantity: 1 }] })).status, 409);
  await db.from("products").insert({ ...watch, id: "peer", slug: "blaue-uhr", source_language: "de", name: "Uhr", description, stock_quantity: 0 });
  assert.equal((await buy()).status, 409);
  assert.equal((await ask()).status, 404);
  await db.from("products").update({ status: "draft" }).eq("id", "peer");
  for (const change of [{ status: "draft" }, { dealer_id: "kariv-owner" }, { dealer_id: null }, { stock_quantity: 0 }, { images: [] }]) {
    await db.from("products").update({ ...watch, ...change }).eq("id", productId);
    assert.equal((await buy()).status, 409, JSON.stringify(change));
    assert.equal((await ask()).status, 404, JSON.stringify(change));
  }
  await db.from("products").update(watch).eq("id", productId);
  await db.from("translations").delete().eq("entity_id", productId).eq("field_name", "description");
  assert.equal((await buy()).status, 409);
  assert.equal((await ask()).status, 404);
  const { data } = await db.from("checkout_orders").select("id").eq("store_id", storeId);
  assert.equal(data.length, 0);
});

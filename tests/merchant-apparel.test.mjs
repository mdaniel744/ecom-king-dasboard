import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as karivLinks from "../lib/kariv-product-url.ts";
import * as xmlCopy from "../lib/kariv-xml-copy.ts";
import * as apparel from "../lib/merchant-apparel.ts";
import * as apexOptions from "../lib/apex-options.ts";
import * as karivPricing from "../lib/kariv-listing-pricing.mjs";
import * as merchantLocales from "../lib/merchant-locales.ts";
import * as identifiers from "../lib/product-identifiers.ts";
import * as merchantQueue from "../lib/merchant-sync-queue.ts";

const require = createRequire(import.meta.url);
const store = { id: "00000000-0000-4000-8000-000000000001", name: "Apparel Store", domain: "store.example",
  google_merchant_id: "123", google_merchant_datasource_id: "456", google_content_language: "en",
  google_feed_label: "DE", google_feed_labels: ["DE"], enabled_locales: [], google_push_locales: [], product_url_path: "products" };
const product = { id: "00000000-0000-4000-8000-000000000002", store_id: store.id, name: "Cotton shirt", slug: "cotton-shirt",
  description: "A cotton shirt with red, green and black fabric.", price: 25, currency: "EUR", status: "active", condition: "new",
  images: ["https://store.example/shirt.jpg"], brand: "Shirt Brand", mpn: "SHIRT-1", category_id: null, family_id: null,
  attributes: { Color: "Red/Green/Black", Gender: "unisex", "Age group": "adult", Material: "Cotton", Size: "M" } };

function loadModule(path, mocks) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  compileFunction(compiled, ["require", "module", "exports", "process", "setTimeout"])((key) => {
    if (key in mocks) return mocks[key];
    if (key === "server-only") return {};
    assert.ok(!key.startsWith("@/"), `Unmocked dependency: ${key}`);
    return require(key);
  }, module, module.exports, { env: { GOOGLE_MERCHANT_SERVICE_ACCOUNT_KEY: JSON.stringify({ client_email: "test@example.com", private_key: "test-key" }) } }, (callback) => { callback(); return 0; });
  return module.exports;
}

test("color policies reject four colors, commas, empty segments, excessive lengths and hex codes", () => {
  for (const color of ["Red/Green/Black/White", "Red,Green", "Red//Black", "#ffffff", "123", "a".repeat(41), `${"a".repeat(40)}/${"b".repeat(40)}/${"c".repeat(20)}`]) {
    assert.ok(apparel.merchantApparelIssues({ Color: color }).some(issue => issue.field === "color"), color);
  }
  assert.deepEqual(apparel.merchantApparelIssues({ Color: "Red / Green / Black", Material: "Cotton/Polyester" }), []);
});

test("color is free text, including custom product colors, and adult is labeled 13+ years", () => {
  for (const color of ["Navy Blue", "Beige", "Lavender Blush", "Toasted Walnut", "Navy Blue/Gold/Ivory"]) {
    assert.deepEqual(apparel.merchantApparelIssues({ Color: color }), []);
    assert.equal(apparel.merchantApparelApiAttributes({ Color: color }).color, color);
    assert.equal(apparel.merchantApparelXml({ Color: color }), `<g:color>${color}</g:color>`);
  }
  assert.equal(apparel.MERCHANT_AGE_GROUP_OPTIONS.find(option => option.value === "adult").label, "Adult (13+ years)");
  assert.equal(apparel.merchantApparelApiAttributes({ "Age group": "adult" }).ageGroup, "ADULT");
  assert.equal(apparel.merchantApparelXml({ "Age group": "adult" }), "<g:age_group>adult</g:age_group>");
});

test("preset enum values, blanks and invalid imported demographics are handled explicitly", () => {
  for (const gender of ["male", "female", "unisex"]) for (const age_group of ["newborn", "infant", "toddler", "kids", "adult"]) {
    assert.deepEqual(apparel.merchantApparelIssues({ Gender: gender, age_group }), []);
  }
  assert.equal(apparel.merchantApparelIssues({ Gender: "unknown", "Age group": "senior" }).length, 2);
  assert.deepEqual(apparel.merchantApparelApiAttributes({}), {});
  assert.equal(apparel.merchantApparelXml({}), "");
});

test("legacy storefront gender labels are accepted without changing saved product attributes", () => {
  for (const [label, expected] of [[" Men ", "male"], ["WOMEN", "female"]]) {
    const attributes = { Gender: label };
    assert.equal(apparel.readMerchantApparel(attributes).gender, expected);
    assert.deepEqual(apparel.merchantApparelIssues(attributes), []);
    assert.equal(apparel.merchantApparelApiAttributes(attributes).gender, expected.toUpperCase());
    assert.equal(apparel.merchantApparelXml(attributes), `<g:gender>${expected}</g:gender>`);
    assert.equal(attributes.Gender, label);
  }
});

test("editing or clearing an apparel field updates aliases while preserving unrelated variant attributes", () => {
  const entries = [["Size", "M"], ["Colour", "Blue"], ["color", "Black"], ["Condition", "new"]];
  const updated = apparel.updateMerchantApparel(entries, "color", "Red/Green/Black");
  assert.deepEqual(Object.fromEntries(updated), { Size: "M", Color: "Red/Green/Black", Condition: "new" });
  assert.equal(apparel.readMerchantApparel(updated).color, "Red/Green/Black");
  assert.deepEqual(Object.fromEntries(apparel.updateMerchantApparel(updated, "color", "")), { Size: "M", Condition: "new" });
  assert.equal(entries[1][1], "Blue");
});

test("text editing retains word spaces, and sync normalizes slash spacing without changing color order", () => {
  const edited = apparel.updateMerchantApparel([], "color", "Light ");
  assert.equal(apparel.readMerchantApparel(edited).color, "Light ");
  assert.equal(apparel.merchantApparelApiAttributes({ Colour: " Red / Green / Black " }).color, "Red/Green/Black");
  assert.equal(apparel.merchantApparelApiAttributes({ Gender: "Female", age_group: "KIDS" }).gender, "FEMALE");
});

test("Merchant API sync sends apparel fields with uppercase enums and each variant's own details", async () => {
  const calls = [];
  const module = loadModule("../lib/google-merchant.ts", {
    "@/lib/kariv-product-url": karivLinks,
    "@/lib/merchant-api-client": { GoogleMerchantConfigError: class extends Error {}, getMerchantAuthClient: () => ({
      async request(args) { calls.push(args); return { data: { name: "inserted" } }; },
    }) },
    "@/lib/kariv-gmc-policy": {},
    "@/lib/supabase-admin": {},
    "@/lib/merchant-rules": { checkProductForMerchant: () => [], hasBlockingIssues: () => false },
    "@/lib/html": { stripHtml: value => value },
    "@/lib/market-pricing": { convertPriceForMarket: async (amount, currency) => ({ amount, currency }) },
    "@/lib/merchant-locales": merchantLocales,
    "@/lib/product-identifiers": { resolveProductMpn: p => p.mpn },
    "@/lib/merchant-apparel": apparel,
    "@/lib/merchant-translations": { selectMerchantTranslation: p => ({ name: p.name, description: p.description }), MERCHANT_TRANSLATION_FIELDS: [] },
  });
  await module.upsertGoogleProduct(store, product);
  const first = calls[0].data.productAttributes;
  assert.equal(first.color, "Red/Green/Black");
  assert.equal(first.gender, "UNISEX");
  assert.equal(first.ageGroup, "ADULT");
  assert.equal(first.material, "Cotton");
  await module.upsertGoogleProduct(store, { ...product, family_id: "family", attributes: { Colour: "Blue", Gender: "female", "Age Group": "kids", Material: "Wool" } });
  assert.equal(calls[1].data.productAttributes.color, "Blue");
  assert.equal(calls[1].data.productAttributes.gender, "FEMALE");
  assert.equal(calls[1].data.productAttributes.ageGroup, "KIDS");
  assert.equal(calls[1].data.productAttributes.itemGroupId, "family");
  await module.upsertGoogleProduct(store, { ...product, attributes: {} });
  for (const field of ["color", "gender", "ageGroup", "material"]) assert.ok(!(field in calls[2].data.productAttributes));
});

test("XML feed keeps the full catalog when a legacy product uses Women as its saved gender", async () => {
  const legacy = { ...product, id: "00000000-0000-4000-8000-000000000003", attributes: { Gender: "Women" } };
  const db = { from(table) {
    const query = { select() { return this; }, eq() { return this; }, not() { return this; }, order() { return this; }, range() { return this; },
      maybeSingle() { return Promise.resolve({ data: store, error: null }); },
      then(resolve) { return Promise.resolve({ data: table === "products" ? [product, legacy] : [], error: null }).then(resolve); } };
    return query;
  } };
  const feed = loadModule("../app/api/feeds/[storeId]/google.xml/route.ts", {
    "@/lib/apex-options": apexOptions,
    "@/lib/kariv-feed-inventory": {},
    "@/lib/kariv-xml-copy": xmlCopy,
    "@/lib/merchant-locales": merchantLocales,
    "@/lib/kariv-gmc-policy": {}, "@/lib/kariv-gmc-guard": {},
    "@/lib/kariv-marketplace-dealers": {}, "@/lib/kariv-merchant-offers": {}, "@/lib/kariv-public-inventory": {},
    "@/lib/supabase-admin": { supabaseAdmin: db },
    "@/lib/google-merchant": { buildProductLink: () => "https://store.example/products/cotton-shirt", getTranslationsByLocaleBatch: async () => new Map([product, legacy].map(p => [p.id, new Map([["en", { name: p.name, description: p.description }]])])) },
    "@/lib/market-pricing": { createMarketPriceConverter: async () => ({ convert: (amount, currency) => ({ amount, currency }) }) },
    "@/lib/product-identifiers": { resolveProductMpn: p => p.mpn },
    "@/lib/merchant-translations": { MerchantTranslationError: class extends Error {} },
    "@/lib/merchant-apparel": apparel,
  });
  const response = await feed.GET(new Request(`https://store.example/api/feeds/${store.id}/google.xml`), { params: Promise.resolve({ storeId: store.id }) });
  assert.equal(response.status, 200);
  const xml = await response.text();
  for (const tag of ["<g:color>Red/Green/Black</g:color>", "<g:gender>unisex</g:gender>", "<g:age_group>adult</g:age_group>", "<g:material>Cotton</g:material>"]) assert.ok(xml.includes(tag), tag);
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(match => match[1]);
  assert.equal(items.length, 2);
  assert.match(items[1], new RegExp(`<g:id>${legacy.id}</g:id>`));
  assert.match(items[1], /<g:gender>female<\/g:gender>/);
  assert.equal(apparel.merchantApparelXml({ Material: "Cotton & Linen" }), "<g:material>Cotton &amp; Linen</g:material>");
});

test("invalid supplied apparel details cannot reach either Google submission format", () => {
  for (const attrs of [{ Gender: "unknown" }, { "Age group": "teen" }, { Color: "Red/Green/Black/White" }, { Material: "a".repeat(201) }]) {
    assert.throws(() => apparel.merchantApparelApiAttributes(attrs), /Google apparel details/);
    assert.throws(() => apparel.merchantApparelXml(attrs), /Google apparel details/);
  }
});

function productSaveFixture(currentStore = store) {
  const saved = [];
  const validation = loadModule("../lib/validation.ts", {});
  const actions = loadModule("../app/dashboard/products/actions.ts", {
    "next/cache": { revalidatePath() {} }, "next/server": { after() {} },
    "@/lib/get-current-store": { getCurrentStore: async () => currentStore },
    "@/lib/supabase-admin": { supabaseAdmin: { from(table) {
      assert.equal(table, "products");
      return { insert(payload) { saved.push(payload); return this; }, select() { return this; },
        single() { return Promise.resolve({ data: { id: product.id, ...saved.at(-1) }, error: null }); } };
    } } },
    "@/lib/slug": { slugify: value => value.toLowerCase().replaceAll(" ", "-") },
    "@/lib/google-merchant": { GoogleMerchantConfigError: class extends Error {}, GoogleMerchantValidationError: class extends Error {} },
    "@/lib/kariv-listing-pricing.mjs": karivPricing,
    "@/lib/merchant-rules": {}, "@/lib/merchant-locales": merchantLocales, "@/lib/market-pricing": {},
    "@/lib/merchant-product-type": { buildMerchantProductType: async () => null },
    "@/lib/validation": validation,
    "@/lib/product-identifiers": identifiers,
    "@/lib/product-seo-store": {},
    "@/lib/merchant-sync-queue": merchantQueue,
    "@/lib/bulk-product-management": loadModule("../lib/bulk-product-management.ts", {}),
    "@/lib/action-result": { ok: () => ({ success: true }), toActionResult: error => ({ success: false, fieldErrors: error.fieldErrors }) },
    "@/lib/translate": { TranslationError: class extends Error {} },
    "@/lib/product-translation-workflow": { productContentValues: value => value,
      prepareProductContentForSave: async () => ({ primary: {}, incomingTranslations: [] }), saveIncomingProductTranslations: async () => {} },
    "@/lib/merchant-apparel": apparel,
  });
  return { actions, saved };
}

test("product saves validate GTIN, preserve leading zeroes and permit clearing a barcode", async () => {
  const { actions, saved } = productSaveFixture();
  const form = new FormData();
  form.set("name", "Model");
  form.set("gtin", "036000291451");
  assert.match((await actions.createProduct(form)).fieldErrors.gtin, /GTIN/);
  assert.equal(saved.length, 0);
  form.set("gtin", "036000291452");
  assert.equal((await actions.createProduct(form)).success, true);
  assert.equal(saved[0].gtin, "036000291452");
  form.set("gtin", "");
  assert.equal((await actions.createProduct(form)).success, true);
  assert.equal(saved[1].gtin, null);
});

test("the Kariv create action defaults omitted currency to EUR and rejects a foreign currency before insertion", async () => {
  const { actions, saved } = productSaveFixture({ ...store, id: "7efd71bc-0287-4f40-8a2f-1de330c49522" });
  const form = new FormData();
  form.set("name", "Watch");
  form.set("price", "1100");
  form.set("currency", "GBP");
  const invalid = await actions.createProduct(form);
  assert.equal(invalid.success, false);
  assert.match(invalid.fieldErrors.currency, /EUR/);
  assert.equal(saved.length, 0);
  form.delete("currency");
  assert.equal((await actions.createProduct(form)).success, true);
  assert.deepEqual(saved.map(row => [row.price, row.currency]), [[1100, "EUR"]]);
});

test("the product save persists apparel details into the existing attributes, including clear and validation", async () => {
  const { actions, saved } = productSaveFixture();
  const form = new FormData();
  form.set("name", product.name); form.set("currency", "EUR");
  form.set("google_color", "Red/Green/Black"); form.set("google_gender", "female");
  form.set("google_age_group", "kids"); form.set("google_material", "Cotton");
  form.append("attr_key", "Colour"); form.append("attr_value", "Old blue");
  form.append("attr_key", "Size"); form.append("attr_value", "M");
  assert.equal((await actions.createProduct(form)).success, true);
  assert.equal(saved[0].store_id, store.id);
  assert.deepEqual(saved[0].attributes, { Color: "Red/Green/Black", Gender: "female", "Age group": "kids", Material: "Cotton", Size: "M" });
  assert.deepEqual(apparel.readMerchantApparel(saved[0].attributes), { color: "Red/Green/Black", gender: "female", age_group: "kids", material: "Cotton" });
  form.set("google_gender", "none");
  assert.equal((await actions.createProduct(form)).success, true);
  assert.ok(!("Gender" in saved[1].attributes));
  form.set("google_color", "Red,Green");
  const failed = await actions.createProduct(form);
  assert.equal(failed.success, false);
  assert.match(failed.fieldErrors.google_color, /separated by/);
  assert.equal(saved.length, 2);
});

test("CSV and JSON backup restores preserve every apparel value and unrelated attribute", () => {
  const transfer = loadModule("../lib/product-transfer.ts", { "@/lib/slug": { slugify: value => value } });
  const source = { ...product, stock_quantity: 1, is_featured: false };
  const [row] = transfer.buildProductBackupRows([source], { categories: [], brands: [], collections: [], families: [] });
  const csvRows = transfer.parseCsvTable(transfer.productRowsToCsv([row]));
  const csvProduct = transfer.parseProductImportRow(csvRows[0]);
  const jsonProduct = transfer.parseProductImportRow({ ...row, attributes: source.attributes });
  assert.deepEqual(csvProduct.attributes, source.attributes);
  assert.deepEqual(jsonProduct.attributes, source.attributes);
});

const apex = { ...store, id: apexOptions.APEX_STORE, domain: "www.apexrelaysports.com",
  google_feed_label: "US", google_feed_labels: ["US"] };

test("Apex blocks generic product uploads and deletes, including stale single and batch actions", async () => {
  const api = loadModule("../lib/google-merchant.ts", {
    "@/lib/merchant-locales": merchantLocales, "@/lib/merchant-api-client": {
      GoogleMerchantConfigError: class extends Error {}, getMerchantAuthClient() { assert.fail("Google must not be called"); },
    },
    "@/lib/kariv-product-url": karivLinks, "@/lib/merchant-rules": {}, "@/lib/merchant-translations": {},
    "@/lib/product-identifiers": identifiers, "@/lib/merchant-apparel": apparel,
    "@/lib/supabase-admin": {}, "@/lib/market-pricing": {}, "@/lib/html": {},
  });
  await assert.rejects(api.upsertGoogleProduct(apex, product), /scheduled XML feed/);
  await assert.rejects(api.deleteGoogleProduct(apex, product.id), /scheduled XML feed/);
  const { actions } = productSaveFixture(apex);
  assert.match((await actions.syncProductToGoogle(product.id)).error, /scheduled XML feed/);
  assert.match((await actions.syncAllProductsToGoogle({ productIds: [product.id] })).error, /scheduled XML feed/);
});

test("Apex XML preserves selected links, canonical models, options, verified identifiers and checkout gates", async (t) => {
  const options = [
    ["064", "Headband", ["Over The Head", "Behind The Head"]],
    ["067", "Connector", ["Hytera M1 / Stilo (M)", "Motorola M1 / Stilo (M)", "Hytera M1 / Imsa (F)", "Motorola M1 / Imsa (F)"]],
    ...["073", "086", "090"].map(code => [code, "Expiry year", ["2031", "2032"]]),
  ];
  const variants = options.flatMap(([group, name, values]) => values.map((value, index) => {
    const sku = "AR-" + group + "-0" + (index + 1);
    return { id: "id-" + sku, sku, groupTitle: "Family & " + group,
      path: "/products/model-" + group + "?variant=" + sku, price: 2500, available: true,
      variantOption: { name, value }, shipping: "parcel" };
  }));
  variants[0].gtin = "036000291452";
  variants[0].mpn = "PART-001";
  variants[1].gtin = "036000291451";
  variants[1].mpn = variants[1].sku;
  variants[2].available = false;
  const rows = variants.map((v, i) => ({
    ...product, id: v.id, sku: v.sku, family_id: v.sku.slice(0, 6), store_id: apex.id, currency: "USD",
    attributes: { Color: "Black" }, stock_quantity: i === 3 ? 0 : 1,
    mpn: i === 4 ? "MFR-123" : v.sku, gtin: i === 4 ? "4006381333931" : null,
  }));
  rows.push({ ...rows[0], id: "unlisted" });
  const snapshot = { storeId: apex.id, variants, checkout: true };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://www.apexrelaysports.com/api/merchant/variants");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    return Response.json(snapshot);
  });
  const db = { from(table) {
    const query = { select: () => query, eq: () => query, not: () => query, order: () => query,
      maybeSingle: () => ({ data: apex }), range: () => ({ data: rows }), data: [] };
    assert.ok(["stores", "products", "categories"].includes(table));
    return query;
  } };
  const feed = loadModule("../app/api/feeds/[storeId]/google.xml/route.ts", {
    "@/lib/apex-options": apexOptions, "@/lib/supabase-admin": { supabaseAdmin: db },
    "@/lib/kariv-feed-inventory": {}, "@/lib/kariv-gmc-policy": {}, "@/lib/kariv-gmc-guard": {},
    "@/lib/kariv-xml-copy": xmlCopy,
    "@/lib/kariv-marketplace-dealers": {}, "@/lib/kariv-public-inventory": {},
    "@/lib/merchant-locales": merchantLocales, "@/lib/merchant-apparel": apparel,
    "@/lib/product-identifiers": identifiers, "@/lib/merchant-translations": { MerchantTranslationError: class extends Error {} },
    "@/lib/google-merchant": { getTranslationsByLocaleBatch: async () => new Map(rows.map(p => [p.id, new Map([["en", p]])])) },
    "@/lib/market-pricing": { createMarketPriceConverter: async () => ({ convert: (amount, currency) => ({ amount, currency }) }) },
  });
  async function getItems() {
    const result = await feed.GET(new Request("https://example.test/google.xml"), { params: Promise.resolve({ storeId: apex.id }) });
    assert.equal(result.status, 200);
    return [...(await result.text()).matchAll(/<item>([\s\S]*?)<\/item>/g)].map(m => m[1]);
  }
  const items = await getItems();
  assert.equal(items.length, 12);
  for (const [i, item] of items.entries()) {
    const { path, variantOption } = variants[i];
    assert.ok(item.includes("<link>https://" + apex.domain + path + "</link>"));
    assert.ok(item.includes("<g:canonical_link>https://" + apex.domain + path.split("?")[0] + "</g:canonical_link>"));
    assert.ok(item.includes("<g:item_group_id>" + rows[i].family_id + "</g:item_group_id>"));
    assert.ok(item.includes("<g:item_group_title>Family &amp; " + rows[i].family_id.slice(-3) + "</g:item_group_title>"));
    assert.ok(item.includes("<g:variant_option><g:name>" + variantOption.name + "</g:name><g:value>" + variantOption.value + "</g:value></g:variant_option>"));
    assert.equal(item.includes("<g:availability>in_stock"), i !== 2 && i !== 3);
    assert.doesNotMatch(item, /<g:(size|identifier_exists)>/);
  }
  assert.match(items[0], /<g:gtin>036000291452<\/g:gtin>/);
  assert.match(items[0], /<g:mpn>PART-001<\/g:mpn>/);
  assert.doesNotMatch(items[1], /<g:(gtin|mpn)>/);
  assert.match(items[4], /<g:gtin>4006381333931<\/g:gtin>/);
  assert.match(items[4], /<g:mpn>MFR-123<\/g:mpn>/);
  for (const state of [false, "true", undefined]) {
    snapshot.checkout = state;
    assert.ok((await getItems()).every(item => item.includes("<g:availability>out_of_stock")));
  }
  for (const v of variants) { delete v.variantOption; delete v.groupTitle; }
  assert.ok((await getItems()).every(item => !item.includes("<g:variant_option>")));
  variants[0].path = variants[1].path;
  await assert.rejects(apexOptions.apexOptions(apex.id, apex.domain, "en", "US"), /Invalid Apex Relay variant/);
});

test("Apex requires documented variant MPNs, without generated codes or automated reference copies", async () => {
  const generator = loadModule("../app/dashboard/products/generate-mpn-action.ts", {
    "@/lib/get-current-store": { getCurrentStore: async () => apex },
    "@/lib/tenant-ids": { APEX_STORE_ID: apex.id },
  });
  const result = await generator.generateMpn("Helmet", "Bell", "Helmets");
  assert.equal(result.mpn, null);
  assert.match(result.error, /manufacturer/);

  const { actions, saved } = productSaveFixture(apex);
  const form = new FormData();
  form.set("name", "Helmet");
  form.set("reference_number", "K1");
  for (const mpn of ["AR-019-01", "MPN-1234", "BELL-HELMET-BC12", "Unknown"]) {
    form.set("mpn", mpn);
    assert.match((await actions.createProduct(form)).fieldErrors.mpn, /manufacturer/);
  }
  assert.equal(saved.length, 0);
  form.set("mpn", "");
  assert.equal((await actions.createProduct(form)).success, true);
  assert.equal(saved[0].mpn, null);
  assert.equal(saved[0].reference_number, "K1");
  form.set("mpn", "1420C01");
  assert.equal((await actions.createProduct(form)).success, true);
  assert.equal(saved[1].mpn, "1420C01");
});

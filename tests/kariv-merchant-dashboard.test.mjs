import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as locales from "../lib/merchant-locales.ts";
import * as metaMarkets from "../lib/kariv-meta-markets.ts";
import { KARIV_GLAMOUR_STORE_ID } from "../lib/tenant-ids.js";

const require = createRequire(import.meta.url);
const kariv = { id: KARIV_GLAMOUR_STORE_ID, google_feed_label: "DE" };
const otherStore = { ...kariv, id: "other-store" };

function load(path, mocks = {}) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: path,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    },
  });
  const module = { exports: {} };
  compileFunction(outputText, ["module", "exports", "require"])(module, module.exports, (key) => {
    if (key === "@/lib/merchant-locales") return locales;
    if (["zod", "react", "react/jsx-runtime"].includes(key)) return require(key);
    return mocks[key] ?? {};
  });
  return module.exports;
}

const xmlDirectory = "../app/dashboard/market/xml-feed-urls";
function xmlPage(store, mode = "standard", opts = {}) {
  const inventory = { products: [{}, {}, {}], offers: new Map([["a", {}], ["b", {}]]), skipped: { unavailable: 1 }, corrections: [] };
  const { KarivXmlFeeds } = load(`${xmlDirectory}/kariv-xml-feeds.tsx`, { "lucide-react": { Check: "svg", Copy: "svg", ExternalLink: "svg" } });
  const path = opts.meta ? "../app/dashboard/market/facebook/page.tsx" : `${xmlDirectory}/page.tsx`;
  const { default: Page } = load(path, {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "viewer" }) },
    "@/lib/kariv-meta-settings": { readMarkets: async () => ({}) },
    "./market-manager": { MarketManager: () => createElement("div", null, "Market management") },
    "@/lib/get-current-store": { getCurrentStore: async () => store },
    "@/lib/kariv-feed-account": { karivFeedAccount: () => ({ mode }) },
    "@/lib/kariv-feed-inventory": { loadKarivXmlInventory: async (_, id) => {
      opts.reads?.push(id);
      if (opts.fail) throw new Error("private server diagnostic");
      return inventory;
    } },
    "@/lib/kariv-gmc-guard": { karivGmcQuotaThreshold: () => opts.limit ?? 10000 },
    "@/lib/kariv-xml-copy": { selectKarivXmlOffers: (snapshot, locale) => {
      assert.equal(snapshot, inventory);
      opts.languages?.push(locale);
      return new Map([...inventory.offers].slice(0, ({ de: 2, en: 1, cs: 0, fr: 2, es: 2 })[locale]));
    } },
    "@/app/dashboard/settings/settings-form": { SettingsForm: ({ section }) => createElement("form", null, section) },
    "./kariv-xml-feeds": { KarivXmlFeeds },
    "../xml-feed-urls/kariv-xml-feeds": { KarivXmlFeeds },
    "next/navigation": { notFound: () => { throw new Error("NEXT_NOT_FOUND"); } },
    "next/link": { default: "a" },
  });
  return Page({ searchParams: Promise.resolve(opts.review ? { review: "1" } : {}) }).then(renderToStaticMarkup);
}

test("Kariv offers five production XML URLs before hydration without enabling direct API sync or extra countries", async () => {
  const html = await xmlPage({ ...kariv, google_feed_labels: ["DE", "CZ"], google_content_language: "en", enabled_locales: ["de", "cs"] });
  assert.equal(html.match(/<input\b/g)?.length, 5);
  assert.equal(html.match(/>Copy URL<\/button>/g)?.length, 5);
  for (const code of ["de", "en", "cs", "fr", "es"]) {
    const url = `https://mycontainergmbh.com/api/feeds/${kariv.id}/google.xml?market=DE&amp;locale=${code}`;
    assert.ok(html.includes(`value="${url}"`));
    assert.ok(html.includes(`href="${url}"`));
    assert.ok(html.includes(`data-flag="${code}"`));
  }
  assert.doesNotMatch(html, /market=CZ/);
  assert.match(html, /Direct API sync is paused/);
  assert.match(html, /Google-approved multi-seller account/);
  assert.match(html, /Google can still fetch products from any XML URL connected to Merchant Center/);
  assert.doesNotMatch(html, /Product exports are paused|Once exports are enabled/);
  assert.match(html, /German XML feed to avoid duplicates/);
  assert.match(html, /href="\/dashboard\/market\/google-merchant-center#api-data-source"/);
  assert.match(html, /Check German feed readiness/);
  assert.doesNotMatch(await xmlPage(kariv, "multi-seller"), /Direct API sync is paused/);
  assert.doesNotMatch(await xmlPage(kariv, "single-seller"), /multi-seller account|Direct API sync is paused/);
});

test("localized XML counts and the expanded review use one store-scoped inventory read", async () => {
  const reads = [], languages = [];
  const html = await xmlPage(kariv, "standard", { reads, languages, review: true });
  assert.deepEqual(reads, [kariv.id]);
  assert.deepEqual(languages, ["de", "en", "cs", "fr", "es"]);
  const rows = html.match(/<li\b.*?<\/li>/g);
  assert.equal(rows.length, 5);
  assert.match(rows[0], /German.*2 watches/);
  assert.match(rows[1], /English.*1 watch</);
  assert.match(rows[2], /Czech.*0 watches/);
  assert.match(html, /3 active listings reviewed. 2 pass the shared checks/);
  assert.doesNotMatch(html, /Count unavailable/);
});

test("XML inventory failures and quota failures never appear as empty feeds", async () => {
  const error = await xmlPage(kariv, "standard", { fail: true, review: true });
  assert.match(error, /Could not verify/);
  assert.equal(error.match(/Count unavailable/g)?.length, 5);
  assert.doesNotMatch(error, /private server diagnostic|German listing checks|0 watches/);
  const over = await xmlPage(kariv, "standard", { limit: 1 });
  assert.match(over, /exceed the configured product limit/);
  assert.equal(over.match(/Count unavailable/g)?.length, 3);
  assert.match(over, /1 watch</);
});

test("Kariv respects the Germany delivery requirement and leaves other stores on the existing form", async () => {
  const reads = [];
  const disabled = await xmlPage({ ...kariv, google_feed_labels: ["CZ"] }, "standard", { reads, review: true });
  assert.match(disabled, /Enable Germany/);
  assert.doesNotMatch(disabled, /google\.xml/);
  const other = await xmlPage(otherStore, "standard", { reads });
  assert.deepEqual(reads, []);
  assert.match(other, /<form>xml-feed-urls<\/form>/);
  assert.doesNotMatch(other, /24kariv|mycontainergmbh|Product exports are paused/);
});

test("the Kariv-only Facebook & Instagram page lists five Meta feeds from one catalog read", async () => {
  const { navItems } = load("../lib/nav-items.ts");
  const item = navItems.find(group => group.label === "Market").children
    .find(link => link.href === "/dashboard/market/facebook");
  assert.equal(item.label, "Facebook & Instagram");
  assert.equal(item.karivOnly, true);
  const reads = [], languages = [];
  const html = await xmlPage(kariv, "standard", { meta: true, reads, languages });
  assert.match(html, /Market management/);
  assert.match(html, /Free insured delivery to 6 countries/);
  assert.doesNotMatch(html, /Delivery to Germany only/);
  const codes = ["cs", "de", "en", "fr", "es"];
  assert.deepEqual(reads, [kariv.id]);
  assert.deepEqual(languages.sort(), [...codes].sort());
  const urls = codes.map(code => `https://mycontainergmbh.com/api/feeds/${kariv.id}/meta.xml?market=DE&amp;locale=${code}`);
  assert.deepEqual(Array.from(html.matchAll(/<input\b[^>]*value="([^"]+)"/g), m => m[1]), urls);
  for (const url of urls) assert.ok(html.includes(`href="${url}"`));
  assert.equal(html.match(/>Copy URL<\/button>/g)?.length, 5);
  assert.match(html, /Czech.*0 watches.*German.*2 watches.*English.*1 watch</s);
  assert.doesNotMatch(html, /google\.xml|market=CZ/);
});

test("the Meta page guards other tenants and disabled delivery and keeps inventory errors private", async () => {
  const opts = { meta: true, reads: [] };
  await assert.rejects(xmlPage(otherStore, "standard", opts), /NEXT_NOT_FOUND/);
  const disabled = await xmlPage({ ...kariv, google_feed_labels: ["CZ"] }, "standard", opts);
  assert.doesNotMatch(disabled, /meta\.xml/);
  assert.deepEqual(opts.reads, []);
  const failed = await xmlPage(kariv, "standard", { meta: true, fail: true });
  assert.doesNotMatch(failed, /private server diagnostic|0 watches/);
  assert.match(failed, /Count unavailable|role="alert"/);
});

test("Kariv's feed card points to the dedicated language list", () => {
  const { SettingsForm } = load("../app/dashboard/settings/settings-form.tsx", {
    "@/components/ui/card": { Card: "section", CardTitle: "h2", CardHeader: "header", CardContent: "div" },
    "next/link": { default: "a" },
  });
  const html = renderToStaticMarkup(createElement(SettingsForm, {
    store: { ...kariv, google_content_language: "de", enabled_locales: ["de", "cs"] },
    section: "xml-feed-urls",
  }));
  assert.match(html, /href="\/dashboard\/market\/xml-feed-urls"/);
  assert.doesNotMatch(html, /Germany product feed/);
});

test("stale Kariv single and bulk sync actions return feed instructions before accessing Supabase or Google", async () => {
  const actions = load("../app/dashboard/products/actions.ts", {
    "@/lib/get-current-store": { getCurrentStore: async () => kariv },
    "@/lib/validation": load("../lib/validation.ts"),
  });
  const single = await actions.syncProductToGoogle("00000000-0000-4000-8000-000000000001");
  assert.equal(single.success, false);
  assert.match(single.error, /scheduled XML feed/);
  const bulk = await actions.syncAllProductsToGoogle();
  assert.deepEqual(bulk.results, []);
  assert.equal(bulk.error, single.error);
});

test("saving Kariv product languages preserves API IDs and other stores can still edit theirs", async () => {
  for (const store of [kariv, otherStore]) {
    let saved;
    const actions = load("../app/dashboard/market/actions.ts", {
      "next/cache": { revalidatePath() {} },
      "@/lib/validation": load("../lib/validation.ts"),
      "@/lib/get-current-store": { getCurrentStore: async () => store },
      "@/lib/action-result": { ok: () => ({ success: true }) },
      "@/lib/supabase-admin": { supabaseAdmin: { from(table) {
        assert.equal(table, "stores");
        return { update(values) {
          saved = values;
          return { eq(field, id) {
            assert.deepEqual([field, id], ["id", store.id]);
            return { error: null };
          } };
        } };
      } } },
    });
    const form = new FormData();
    form.set("google_content_language", "en");
    form.set("enabled_locales", "de");
    if (store === otherStore) {
      form.set("google_merchant_id", "123");
      form.set("google_merchant_datasource_id", "456");
      form.set("google_push_locales", "de");
    }
    assert.equal((await actions.updateGoogleMerchantSettings(form)).success, true);
    const common = { google_content_language: "en", enabled_locales: ["de"] };
    assert.deepEqual(saved, store === kariv ? common : {
      ...common, google_merchant_id: "123", google_merchant_datasource_id: "456", google_push_locales: ["de"],
    });
  }
});

test("Kariv readiness requires Germany delivery and other stores still require their API settings", () => {
  const { checkStoreMerchantConfig } = load("../lib/merchant-rules.ts");
  assert.deepEqual(checkStoreMerchantConfig(kariv), []);
  assert.deepEqual(checkStoreMerchantConfig({ ...kariv, google_feed_labels: ["CZ"] }).map(i => i.code), ["missing_german_market"]);
  assert.deepEqual(checkStoreMerchantConfig(otherStore).map(i => i.code), ["missing_domain", "missing_merchant_account", "missing_datasource"]);
});

const sourceDir = "../app/dashboard/market/google-merchant-center";
const pair = { google_merchant_id: "123456789", google_merchant_datasource_id: "987654321" };
const savedStore = { ...kariv, ...pair };
const sourceName = `accounts/${pair.google_merchant_id}/dataSources/${pair.google_merchant_datasource_id}`;
const primary = { name: sourceName, input: "API", primaryProductDataSource: { feedLabel: "DE", contentLanguage: "de" } };

function sourceForm(fields = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries({ store_id: kariv.id, ...pair, ...fields })) form.set(key, value);
  return form;
}

function sourceFixture({ store = savedStore, owners = [], source = primary } = {}) {
  const writes = [], requests = [], lookups = [];
  const validation = load("../lib/validation.ts");
  const actions = load(`${sourceDir}/source-actions.ts`, {
    "next/cache": { revalidatePath() {} },
    "@/lib/get-current-store": { getCurrentStore: async () => store },
    "@/lib/validation": validation,
    "@/lib/action-result": load("../lib/action-result.ts", { "@/lib/validation": validation }),
    "@/lib/supabase-admin": { supabaseAdmin: { from(table) {
      assert.equal(table, "stores");
      return {
        select() { return this; },
        update(values) { writes.push(values); return this; },
        eq(key, value) {
          if (writes.length) assert.deepEqual([key, value], ["id", kariv.id]);
          else lookups.push([key, value]);
          return this;
        },
        neq(key, value) { assert.deepEqual([key, value], ["id", kariv.id]); return this; },
        limit() { return { data: owners, error: null }; },
        single() { return { data: { id: kariv.id }, error: null }; },
      };
    } } },
    "@/lib/merchant-api-client": {
      DATASOURCES_API: "https://merchant.test",
      GoogleMerchantConfigError: class extends Error {},
      getMerchantAuthClient: () => ({ request({ method, url }) {
        requests.push([method, url]);
        if (source instanceof Error) throw source;
        return { data: source };
      } }),
    },
  });
  return { ...actions, writes, requests, lookups };
}

test("only the Kariv Merchant page explains the separate API and XML workflows", async () => {
  for (const store of [savedStore, otherStore]) {
    const page = load(`${sourceDir}/page.tsx`, {
      "@/lib/get-current-store": { getCurrentStore: async () => store },
      "@/lib/kariv-feed-account": { karivFeedAccount: () => ({ mode: "standard" }) },
      "@/app/dashboard/settings/settings-form": { SettingsForm: () => createElement("form", null, "Existing settings") },
      "./kariv-merchant-source": { KarivMerchantSource: () => createElement("form", null, "Kariv API setup") },
      "next/link": { default: "a" },
    });
    const html = renderToStaticMarkup(await page.default());
    assert.equal(html.includes("Kariv API setup"), store === savedStore);
    assert.equal(html.includes("Direct API sync is paused"), store === savedStore);
    assert.equal(html.includes("View XML feeds"), store === savedStore);
    assert.doesNotMatch(html, /Product exports are paused/);
    assert.match(html, /Existing settings/);
  }
});

test("Kariv's API form shows saved IDs and separate save and check controls", () => {
  const { KarivMerchantSource } = load(`${sourceDir}/kariv-merchant-source.tsx`, {
    "./kariv-product-sync": { KarivProductSync: ({ storeId, account, source }) => {
      assert.deepEqual([storeId, account, source], [kariv.id, pair.google_merchant_id, pair.google_merchant_datasource_id]);
      return createElement("section", null, "Product sync");
    } },
    "@/components/ui/card": { Card: "section", CardTitle: "h2", CardHeader: "header", CardContent: "div", CardDescription: "p" },
    "@/components/ui/button": { Button: "button" },
    "@/components/ui/input": { Input: "input" },
    "@/components/ui/label": { Label: "label" },
  });
  const html = renderToStaticMarkup(createElement(KarivMerchantSource, { store: savedStore }));
  for (const [name, value] of Object.entries(pair)) {
    assert.ok(html.match(/<input\b[^>]*>/g)?.some(tag => tag.includes(`name="${name}"`) && tag.includes(`value="${value}"`)));
  }
  assert.match(html, /Save API settings/);
  assert.match(html, /Check connection/);
  assert.match(html, /Product sync<\/section>/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(KarivMerchantSource, { store: kariv })), /Product sync<\/section>/);
});

test("Kariv saves or clears only the API pair without publishing", async () => {
  const save = sourceFixture({ store: kariv });
  const form = sourceForm({ google_merchant_id: " 123456789 ", google_merchant_datasource_id: " 987654321 ", google_feed_label: "US" });
  assert.equal((await save.saveKarivMerchantSource(form)).success, true);
  assert.deepEqual(save.lookups, [["google_merchant_id", pair.google_merchant_id]]);
  assert.deepEqual(save.writes, [pair]);
  assert.deepEqual(save.requests, []);
  const clear = sourceFixture();
  assert.equal((await clear.saveKarivMerchantSource(sourceForm({ google_merchant_id: "", google_merchant_datasource_id: "" }))).success, true);
  assert.deepEqual(clear.writes, [{ google_merchant_id: null, google_merchant_datasource_id: null }]);
  assert.deepEqual(clear.requests, []);
});

test("Kariv rejects incomplete, malformed, stale, cross-store and shared account requests", async () => {
  const missing = new FormData();
  missing.set("store_id", kariv.id);
  for (const [form, options] of [
    [missing], [sourceForm({ google_merchant_id: "" })], [sourceForm({ google_merchant_datasource_id: "" })],
    [sourceForm({ google_merchant_id: "1x2" })], [sourceForm({ google_merchant_datasource_id: "12.3" })],
    [sourceForm({ store_id: otherStore.id })], [sourceForm({ store_id: otherStore.id }), { store: { ...otherStore, ...pair } }],
    [sourceForm(), { owners: [otherStore] }],
  ]) {
    const api = sourceFixture(options);
    assert.equal((await api.saveKarivMerchantSource(form)).success, false);
    assert.equal((await api.checkKarivMerchantSource(form)).success, false);
    assert.deepEqual(api.writes, []);
    assert.deepEqual(api.requests, []);
  }
});

test("Kariv checks only the saved primary API source with a read-only Google request", async () => {
  const unrestricted = { ...primary, primaryProductDataSource: {} };
  for (const source of [
    primary, unrestricted, { ...primary, name: "accounts/1/dataSources/2" }, { ...primary, input: "FILE" },
    { name: sourceName, input: "API", supplementalProductDataSource: {} },
    { ...primary, primaryProductDataSource: { contentLanguage: "en" } },
    { ...primary, primaryProductDataSource: { countries: ["AT"] } },
    { ...primary, primaryProductDataSource: { feedLabel: "AT" } },
    Object.assign(new Error("private Google error"), { response: { status: 403 } }),
  ]) {
    const api = sourceFixture({ source });
    const result = await api.checkKarivMerchantSource(sourceForm());
    assert.equal(result.success, source === primary || source === unrestricted);
    if (source instanceof Error) assert.doesNotMatch(result.error, /private Google error/);
    assert.deepEqual(api.lookups, [["google_merchant_id", pair.google_merchant_id]]);
    assert.deepEqual(api.requests, [["GET", `https://merchant.test/${sourceName}`]]);
    assert.deepEqual(api.writes, []);
  }
  const api = sourceFixture();
  for (const key of Object.keys(pair)) {
    assert.equal((await api.checkKarivMerchantSource(sourceForm({ [key]: "111111111" }))).success, false);
  }
  assert.deepEqual(api.requests, []);
  assert.deepEqual(api.writes, []);
});

test("Facebook market editors expose six independent availability controls, localized checks and EUR-only live stock", () => {
  const { MarketManager } = load("../app/dashboard/market/facebook/market-manager.tsx", {
    "@/lib/kariv-meta-markets": metaMarkets,
    "lucide-react": { BadgeCheck: "svg", ChevronDown: "svg", Copy: "svg", Download: "svg", ExternalLink: "svg", RefreshCw: "svg" },
  });
  const initial = Object.fromEntries(metaMarkets.markets.map(code => [code, metaMarkets.newMarket(code)]));
  const render = canEdit => renderToStaticMarkup(createElement(MarketManager, {
    initial, canEdit, storeId: kariv.id, counts: { de: 20, cs: 20, fr: 20, es: 18, en: 19 },
  }));
  const html = render(true);
  assert.equal(html.match(/>Save settings<\/button>/g)?.length, 6);
  assert.equal(html.match(/Check feeds<\/button>/g)?.length, 6);
  assert.equal(html.match(/Country feed availability<select(?![^>]* disabled=)/g)?.length, 6);
  assert.equal(html.match(/>Use live stock<\/option>/g)?.length, 6);
  for (const code of metaMarkets.markets) {
    assert.ok(html.includes("meta.csv?type=country&amp;market=" + code));
  }
  for (const lang of ["de","es","fr"]) assert.ok(html.includes("meta.csv?type=language&amp;locale=" + lang));
  assert.doesNotMatch(html, /meta\.csv\?type=language&amp;locale=cs|Awaiting delivery|Delivery is unavailable/);
  assert.match(html, /Czech primary report/);
  assert.match(html, /Swiss checkout is in EUR/);
  assert.match(html, /Customs clearance/);
  assert.match(html, /1–3 business days in transit/);
  assert.match(html, /3–7 business days in transit/);
  assert.match(html, /metropolitan France/);
  assert.match(html, /Canary Islands, Ceuta and Melilla/);
  initial.CH.currency = "CHF";
  initial.CZ.currency = "CZK";
  initial.AT.locale = "en";
  const plans = render(true);
  assert.equal(plans.match(/Country feed availability<select[^>]* disabled=/g)?.length, 2);
  assert.equal(plans.match(/Select EUR to use live stock/g)?.length, 2);
  assert.match(plans, /meta\.csv\?type=language&amp;locale=en/);
  const viewer = render(false);
  assert.equal(viewer.match(/Country feed availability<select[^>]* disabled=/g)?.length, 6);
  assert.doesNotMatch(viewer, />Save settings<\/button>/);
});

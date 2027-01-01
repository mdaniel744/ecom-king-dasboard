import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as saxes from "saxes";
import * as merchants from "../lib/merchant-locales.ts";
import { OLBORG_STORE_ID, KARIV_GLAMOUR_STORE_ID } from "../lib/tenant-ids.js";
import * as report from "../lib/seo/report.ts";

const base = "https://24kariv.com";
const prefixes = ["", "/en", "/cs", "/fr", "/es"];
const paths = (path) => prefixes.map(prefix => base + prefix + (prefix && path === "/" ? "" : path));
const watch = "/product/rolex-2023";
const compiled = new Map();

class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [Clock.now()])); }
  // December 31 in Pacific time. December 30 is the last complete day.
  static now() { return Date.parse("2027-01-01T07:59:59Z"); }
}
function load(path, dependencies, fetch = () => assert.fail("Unexpected fetch")) {
  if (!compiled.has(path)) {
    const source = readFileSync(new URL("../" + path, import.meta.url), "utf8");
    const { outputText } = ts.transpileModule(source, {
      fileName: path, compilerOptions: {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
      },
    });
    compiled.set(path, compileFunction(outputText, ["exports", "require", "fetch", "Date"]));
  }
  const exports = {};
  compiled.get(path)(exports, key => {
    assert.ok(Object.hasOwn(dependencies, key), "Unexpected dependency " + key);
    return dependencies[key];
  }, fetch, Clock);
  return exports;
}

test("weights positions by impressions, uses ratios of totals, and keeps currencies separate", () => {
  const first = "2026-12-31", last = "2027-01-02";
  const data = {
    search: { rows: [
      { date: first, country: "DE", clicks: 2, impressions: 10, position: 8 },
      { date: last, country: "FR", clicks: 9, impressions: 90, position: 2 },
      { date: "2026-12-30", country: "AT", clicks: 60, impressions: 60, position: 1 },
    ] },
    orders: [
      { date: first, country: "DE", orders: 2, paid: 1, value: 0.1, currency: "EUR" },
      { date: last, country: "DE", orders: 1, paid: 0, value: 0.2, currency: "EUR" },
      { date: last, country: "CZ", orders: 1, paid: 1, value: 71000, currency: "CZK" },
      { date: "2027-01-03", country: "CZ", orders: 2, paid: 1, value: 30, currency: "CZK" },
    ],
    analytics: [
      { date: first, country: "DE", sessions: 2, purchases: 2, converted: 1 },
      { date: last, country: "FR", sessions: 8, purchases: 0, converted: 0 },
    ],
  };
  const { start, total, daily, countries } = report.summarize(data, last, 3);
  assert.equal(start, first);
  assert.equal(total.ctr, 0.11);
  assert.equal(total.position, 2.6);
  assert.equal(total.rate, 0.1);
  assert.equal(total.purchases, 2);
  assert.deepEqual([total.orders, total.paid, total.money], [4, 2, { EUR: 30, CZK: 7100000 }]);
  assert.deepEqual(daily.map(d => [d.date, d.clicks, d.rate]), [[first, 2, 0.5], ["2027-01-01", 0, null], [last, 9, 0]]);
  assert.deepEqual(countries.map(c => c.code).sort(), ["CZ", "DE", "FR"]);
  const french = report.summarize(data, last, 3, "FR");
  assert.deepEqual(french.countries.map(c => c.name), ["France"]);
  assert.deepEqual([french.total.clicks, french.total.orders, french.total.sessions], [9, 0, 8]);
  assert.deepEqual(french.total.money, {});
  const czech = report.summarize(data, last, 3, "CZ");
  assert.deepEqual([czech.total.rate, czech.total.position, czech.total.ctr], [null, null, null]);
});

test("unknown conversions stay unavailable across the affected groups, preserving all other markets", () => {
  const date = "2024-02-29";
  const data = { search: null, orders: null, analytics: [
    { date, country: "ZZ", sessions: 20, purchases: 0, converted: null },
    { date, country: "DE", sessions: 10, purchases: 1, converted: 1 },
  ] };
  const summary = report.summarize(data, "2024-03-01", 2);
  assert.equal(summary.start, date);
  assert.equal(summary.total.rate, null);
  assert.equal(summary.daily[0].rate, null);
  assert.equal(summary.countries.find(c => c.code === "ZZ").name, "Unknown country");
  assert.equal(report.summarize(data, date, 1, "DE").total.rate, 0.1);
  assert.equal(report.summarize({ ...data, analytics: null }, date, 1).total.rate, null);
});

const xml = urls => "<urlset>" + urls.map(url => "<url><loc>" + url + "</loc></url>").join("") + "</urlset>";
const sitemaps = fetch => load("lib/seo/sitemaps.ts", { "server-only": {}, saxes }, fetch);
test("sitemaps deduplicate actual page URLs and ignore nested image and language references", () => {
  const { parseSitemap } = sitemaps();
  const body = '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    '<url><loc>  ' + base + '/en  </loc><image:image><image:loc>https://images.invalid/1</image:loc></image:image>' +
    '<xhtml:link href="https://other.invalid/fr" /></url><url><loc><![CDATA[' + base + '/en]]></loc></url>' +
    '<url><loc>' + base + '/cs</loc></url></urlset>';
  assert.deepEqual([...parseSitemap(body)], [base + "/en", base + "/cs"]);
  for (const url of ["/en", "http://24kariv.com/", base + ".example/", base + "/en?query=test",
    base + "/es#sale", "https://user@24kariv.com/", base + "/en/../shop"]) {
    assert.throws(() => parseSitemap(xml([base + "/", url])));
  }
  assert.throws(() => parseSitemap("<!DOCTYPE urlset>" + body));
  assert.throws(() => parseSitemap("<urlset/>"));
  assert.throws(() => parseSitemap("<urlset><url></urlset>"));
});

test("sitemap inventory retries unavailable files, caches successes and lists only complete watch translations", async () => {
  const calls = [];
  const { sitemapInventory } = sitemaps(async (url, options) => {
    calls.push([url, options.redirect]);
    if (url === base + "/sitemap-pages.xml") return new Response(xml(paths("/")));
    if (url === base + "/sitemap-products.xml") return new Response(xml([
      ...paths(watch), ...paths("/product/limited").slice(0, 4), base + watch,
    ]));
    if (url === base + "/sitemap-content.xml") return calls.length <= 3 ?
      new Response(null, { status: 503 }) : new Response(xml([base + "/guide"]));
    throw new Error("Unexpected sitemap");
  });
  const partial = await sitemapInventory();
  assert.deepEqual(partial.products, [watch]);
  assert.deepEqual(partial.counts.map(c => [c.locale, ...c.totals]), [
    ["de", 1, 2, null], ["en", 1, 2, null], ["cs", 1, 2, null], ["fr", 1, 2, null], ["es", 1, 1, null],
  ]);
  const complete = await sitemapInventory();
  assert.deepEqual(complete.counts.map(c => c.totals[2]), [1, 0, 0, 0, 0]);
  assert.deepEqual(await sitemapInventory(), complete);
  assert.equal(calls.length, 6);
  assert.ok(calls.every(([, redirect]) => redirect === "error"));
});

function dashboard({ demo = false, overrides = {}, products = [watch] } = {}) {
  const store = { id: KARIV_GLAMOUR_STORE_ID, domain: "24kariv.com", smtp_pass: "private-store-field" };
  const calls = [];
  const track = (name, fn) => (...args) => {
    calls.push([name, ...args]);
    return (overrides[name] ?? fn)(...args);
  };
  const deps = {
    "@/lib/get-current-store": { getCurrentStore: async () => store },
    "@/lib/local-demo": { isLocalDemoMode: demo },
    "@/lib/merchant-locales": merchants,
    "@/lib/seo/report": report,
    "@/lib/seo/search": {
      findProperty: track("property", async () => "sc-domain:24kariv.com"),
      inspectPages: track("inspect", async (_, urls) => urls.map(url => ({ url, verdict: "PASS" }))),
      loadSearch: track("search", async () => ({ rows: [] })),
    },
    "@/lib/seo/sitemaps": { sitemapInventory: track("sitemap", async () => ({ products })) },
    "@/lib/seo/analytics": { loadAnalytics: track("ga", async () => null) },
    "@/lib/seo/orders": { loadOrders: track("orders", async () => [{ orders: 1 }]) },
    "@/lib/seo/google": { reportingInfo: track("reporting", () => ({
      email: "public@example.test", searchQuotaProject: "ecom-king-500707",
    })) },
    "next/navigation": { notFound: () => { throw new Error("404"); } },
    "react/jsx-runtime": { jsx: (_, props) => props.data },
    "./dashboard": { SeoDashboard: () => {} },
  };
  const actions = load("app/dashboard/market/seo/actions.ts", deps);
  const page = load("app/dashboard/market/seo/page.tsx", { ...deps, "./actions": actions });
  return { ...actions, page: page.default, store, calls };
}

test("page and action check Kariv membership before reading sources, including cached inspections", async () => {
  for (const demo of [true, false]) {
    const { page, checkIndex, calls, store } = dashboard({ demo });
    if (!demo) {
      assert.equal((await checkIndex("/")).rows.length, 5);
      store.id = OLBORG_STORE_ID; // The other store still claims the Kariv domain.
      calls.length = 0;
    }
    await assert.rejects(page(), /404/);
    assert.equal(await checkIndex("/"), null);
    assert.equal(await checkIndex(watch), null);
    assert.deepEqual(calls, []);
  }
});

test("page sends the same complete Pacific dates to all sources without serializing the store", async () => {
  const { page, calls } = dashboard();
  const data = await page();
  assert.equal(data.yesterday, "2026-12-30");
  for (const name of ["search", "orders", "ga"]) {
    assert.deepEqual(calls.find(c => c[0] === name), [
      name, ...(name === "orders" ? [KARIV_GLAMOUR_STORE_ID] : []), "2026-07-04", data.yesterday,
    ]);
  }
  assert.deepEqual(data.home.rows.map(r => r.url), paths("/"));
  assert.equal(data.analytics, null);
  assert.equal(data.analyticsError, null);
  assert.equal(data.email, "public@example.test");
  assert.equal(data.searchQuotaProject, "ecom-king-500707");
  assert.doesNotMatch(JSON.stringify(data), /private-store-field|smtp_pass/);
});

test("Google failures keep available orders visible and omit raw provider errors and auto-inspections", async () => {
  const fail = status => async () => { throw Object.assign(new Error("private-provider-detail"), { status }); };
  const { page, calls } = dashboard({ overrides: { search: fail(403), ga: fail(429), sitemap: fail(503) } });
  const data = await page();
  assert.deepEqual(data.orders, [{ orders: 1 }]);
  assert.deepEqual([data.search, data.analytics, data.inventory, data.home], [null, null, null, null]);
  assert.match(data.searchError, /read access/);
  assert.match(data.analyticsError, /quota/);
  assert.doesNotMatch(JSON.stringify(data), /private-provider-detail/);
  assert.equal(calls.some(([name]) => name === "inspect" || name === "property"), false);
});

test("Cloud setup errors identify the search project without recommending a property change", async () => {
  for (const [code, fix] of [["project_denied", /serviceusage\.services\.use/], ["disabled", /Enable the Search Console API/]]) {
    const fail = async () => { throw Object.assign(new Error("provider payload"), { status: 403, code }); };
    const data = await dashboard({ overrides: { search: fail, ga: fail } }).page();
    assert.match(data.searchError, fix);
    assert.match(data.searchError, /ecom-king-500707/);
    assert.doesNotMatch(data.searchError, /Restricted|read access/);
    assert.doesNotMatch(data.analyticsError, /ecom-king-500707/);
    assert.doesNotMatch(JSON.stringify(data), /provider payload/);
  }
});

test("URL inspection accepts only explicit pages and listed products, deduplicating concurrent requests", async () => {
  const { checkIndex, calls } = dashboard();
  for (const path of [null, [], "https://other.invalid", base + watch, "/admin", "/en/shop",
    "/product/missing", watch + "?test", "a".repeat(513)]) {
    assert.equal(await checkIndex(path), null);
  }
  assert.equal(calls.some(([name]) => name === "property" || name === "inspect"), false);
  for (const path of ["/", "/shop", watch]) {
    const [a, b] = await Promise.all([checkIndex(path), checkIndex(path)]);
    assert.deepEqual(a.rows.map(r => r.url), paths(path));
    assert.deepEqual(b, a);
  }
  assert.deepEqual(calls.filter(c => c[0] === "inspect"), ["/", "/shop", watch].map(path =>
    ["inspect", "sc-domain:24kariv.com", paths(path)]));
});

test("inspection failures can be retried and new batches cannot exceed the minute limit", async () => {
  let attempts = 0;
  const products = Array.from({ length: 12 }, (_, i) => watch + "-" + i);
  const { checkIndex } = dashboard({ products, overrides: {
    inspect: async (_, urls) => {
      attempts++;
      return urls.map(url => ({ url, verdict: attempts === 1 ? "ERROR" : "PASS" }));
    },
  } });
  assert.equal((await checkIndex("/")).rows[0].verdict, "ERROR");
  assert.equal((await checkIndex("/")).rows[0].verdict, "PASS");
  for (const product of products.slice(0, 8)) assert.ok(await checkIndex(product));
  assert.equal(await checkIndex(products[8]), null);
  assert.equal((await checkIndex("/")).rows[0].verdict, "PASS");
  assert.equal(attempts, 10);
});

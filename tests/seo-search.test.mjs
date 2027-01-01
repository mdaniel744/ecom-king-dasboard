import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../lib/seo/search.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
const loadModule = compileFunction(outputText, ["exports", "require"]);
function search(request) {
  const api = {};
  loadModule(api, (module) => {
    if (module === "server-only") return {};
    assert.equal(module, "./google");
    return { googleRequest: async (scope, url, body) => {
      assert.equal(scope, "search");
      return request(url, body);
    } };
  });
  return api;
}

const root = "https://24kariv.com/";
const domain = "sc-domain:24kariv.com";
const sites = "https://www.googleapis.com/webmasters/v3/sites";
const day = "2026-12-01";
const site = (siteUrl = domain, permissionLevel = "siteRestrictedUser") => ({ siteUrl, permissionLevel });
const row = (code) => ({ keys: [day, code], clicks: 0, impressions: 12, position: 3.2 });

test("loads finalized country traffic for one verified Kariv property and web-only sitemap counts", async () => {
  const codes = ["deu", "FRA", "esp", "CZE", "gbr", "CHE", "aut", "cmr", "usa", "zzz"];
  const { loadSearch } = search((url, body) => {
    if (url === sites) return { siteEntry: [site("sc-domain:other.com"), site(root), site()] };
    if (url === sites + "/sc-domain%3A24kariv.com/sitemaps") {
      assert.equal(body, undefined);
      return { sitemap: [
        { path: root + "sitemap.xml", lastDownloaded: day, warnings: "2", errors: "0",
          contents: [{ type: "image", submitted: 300 }, { type: "web", submitted: "85", indexed: "1" }] },
        { path: root + "pages.xml", isPending: true },
        { path: "https://other.com/sitemap.xml" },
      ] };
    }
    assert.equal(url, sites + "/sc-domain%3A24kariv.com/searchAnalytics/query");
    assert.deepEqual(body, { startDate: day, endDate: day, type: "web", dataState: "final",
      dimensions: ["date", "country"], aggregationType: "byProperty", rowLimit: 25000, startRow: 0 });
    return { rows: codes.map(row) };
  });
  const result = await loadSearch(day, day);
  assert.equal(result.property, domain);
  assert.deepEqual(result.rows.map(r => r.country), ["DE", "FR", "ES", "CZ", "GB", "CH", "AT", "CM", "US", "ZZ"]);
  assert.deepEqual(result.rows[0], { date: day, country: "DE", clicks: 0, impressions: 12, position: 3.2 });
  assert.equal(result.sitemapError, false);
  assert.deepEqual(result.sitemaps, [
    { url: root + "sitemap.xml", submitted: 85, readAt: day, errors: 0, warnings: 2, pending: false },
    { url: root + "pages.xml", submitted: null, readAt: null, errors: 0, warnings: 0, pending: true },
  ]);
  const entries = [...source.matchAll(/\b([A-Z]{3}): "([A-Z]{2})"/g)];
  assert.equal(new Set(entries.map(entry => entry[1])).size, 249);
  assert.equal(new Set(entries.map(entry => entry[2])).size, 249);
});

test("falls back to the exact URL prefix, paginates and keeps traffic if sitemaps fail", async () => {
  const offsets = [];
  const { loadSearch } = search((url, body) => {
    if (url === sites) return { siteEntry: [site(domain, "siteUnverifiedUser"), site(root, "siteFullUser")] };
    if (url.endsWith("/sitemaps")) throw new Error("Google unavailable");
    assert.equal(url, sites + "/https%3A%2F%2F24kariv.com%2F/searchAnalytics/query");
    offsets.push(body.startRow);
    return { rows: body.startRow === 0 ? Array(25000).fill(row("deu")) : [row("cze")] };
  });
  const result = await loadSearch(day, day);
  assert.equal(result.property, root);
  assert.equal(result.rows.length, 25001);
  assert.equal(result.rows.at(-1).country, "CZ");
  assert.deepEqual(offsets, [0, 25000]);
  assert.deepEqual(result.sitemaps, []);
  assert.equal(result.sitemapError, true);
});

test("denies other or unverified properties and never returns incomplete traffic", async () => {
  const attempts = [];
  const denied = search((url) => {
    attempts.push(url);
    return { siteEntry: [site("https://24kariv.com.evil/"), site(root, "siteUnverifiedUser")] };
  });
  await assert.rejects(denied.loadSearch(day, day), { status: 403 });
  assert.deepEqual(attempts, [sites]);
  const incomplete = search((url, body) => {
    if (url === sites) return { siteEntry: [site()] };
    if (url.endsWith("/sitemaps")) return {};
    if (body.startRow > 0) throw Object.assign(new Error("quota"), { status: 429 });
    return { rows: Array(25000).fill(row("cze")) };
  });
  await assert.rejects(incomplete.loadSearch(day, day), { status: 429 });
});

test("validates every URL and the property before spending any inspection quota", async () => {
  let requests = 0;
  const { inspectPages } = search(() => { requests++; });
  for (const invalid of ["http://24kariv.com/", "https://24kariv.com@other.com/",
    "https://24kariv.com.evil/", "https://www.24kariv.com/", root + "fr#test", root + "?token=1"]) {
    await assert.rejects(inspectPages(domain, [root, invalid]));
  }
  await assert.rejects(inspectPages("sc-domain:other.com", [root]));
  await assert.rejects(inspectPages(domain, [root, root]));
  await assert.rejects(inspectPages(domain, Array.from({length: 11}, (_, i) => root + i)));
  assert.equal(requests, 0);
});

test("inspection failures stay distinct from unindexed pages, without leaking errors", async () => {
  const { inspectPages } = search((url, body) => {
    assert.equal(url, "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect");
    assert.equal(body.siteUrl, domain);
    assert.equal(body.languageCode, "en-US");
    if (body.inspectionUrl === root + "fr") throw Object.assign(new Error("sensitive"), { status: 429 });
    if (body.inspectionUrl === root + "cs") return { inspectionResult: { indexStatusResult: {
      verdict: "NEUTRAL", coverageState: "Crawled - currently not indexed",
    } } };
    return { inspectionResult: { indexStatusResult: {
      verdict: "PASS", coverageState: "Indexed", lastCrawlTime: day, googleCanonical: root,
    } } };
  });
  const results = await inspectPages(domain, [root, root + "fr", root + "cs"]);
  assert.deepEqual(results, [
    { url: root, verdict: "PASS", coverage: "Indexed", crawledAt: day, canonical: root },
    { url: root + "fr", verdict: "ERROR", coverage: "Google inspection quota reached", crawledAt: null, canonical: null },
    { url: root + "cs", verdict: "NEUTRAL", coverage: "Crawled - currently not indexed", crawledAt: null, canonical: null },
  ]);
});

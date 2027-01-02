import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as markets from "../lib/kariv-meta-markets.ts";
import * as locales from "../lib/merchant-locales.ts";
import { KARIV_GLAMOUR_STORE_ID as kariv } from "../lib/tenant-ids.js";

const source = readFileSync(new URL("../app/api/feeds/[storeId]/meta.csv/route.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const load = compileFunction(compiled, ["require", "module", "exports"]);
const csv = "id,override,title,description\r\nwatch,de_DE,Uhr,Automatik\r\n";
const localeByMarket = { DE: "de", CZ: "cs", AT: "de", CH: "fr", FR: "fr", ES: "es" };

function fixture({ enabled = true, fail, delivery = ["DE"], currency = "EUR" } = {}) {
  const calls = [], reads = [];
  const inventory = { offers: new Map([["watch", {}]]) };
  const store = { id: kariv, google_feed_labels: delivery, google_feed_label: delivery[0] };
  const diagnostic = new Error("private-system-diagnostic");
  const supabaseAdmin = {
    from(table) {
      reads.push(table);
      return {
        select() { return this; },
        eq(field, value) { assert.equal(field, "id"); assert.equal(value, kariv); return this; },
        async maybeSingle() {
          return fail === "store" ? { data: null, error: diagnostic } : { data: store, error: null };
        },
      };
    },
  };
  const dependencies = {
    "@/lib/tenant-ids": { KARIV_GLAMOUR_STORE_ID: kariv },
    "@/lib/merchant-locales": locales,
    "@/lib/kariv-meta-markets": markets,
    "@/lib/supabase-admin": { supabaseAdmin },
    "@/lib/kariv-meta-settings": {
      async readMarket(market) {
        reads.push("settings");
        if (fail === "settings") throw diagnostic;
        return { ...markets.newMarket(market), currency, enabled, locale: localeByMarket[market] };
      },
    },
    "@/lib/kariv-feed-inventory": {
      async loadKarivXmlInventory(client, id) {
        assert.equal(client, supabaseAdmin);
        assert.equal(id, kariv);
        reads.push("inventory");
        if (fail === "inventory") throw diagnostic;
        return inventory;
      },
    },
    "@/lib/kariv-meta-overrides": {
      buildMetaOverrides(snapshot, market, type, locale, active) {
        assert.equal(snapshot, inventory);
        if (fail === "serializer") throw diagnostic;
        calls.push({ market, type, locale, active });
        return { csv, count: 1, missing: 0 };
      },
    },
  };
  const module = { exports: {} };
  load(key => dependencies[key], module, module.exports);
  function request(query, storeId = kariv) {
    const url = "https://dashboard.example/api/feeds/" + storeId + "/meta.csv?" + query;
    return module.exports.GET(new Request(url), { params: Promise.resolve({ storeId }) });
  }
  return { request, calls, reads };
}

test("Meta CSV accepts each translation independently of market availability", async () => {
  const { request, calls } = fixture({ enabled: false });
  for (const locale of ["de", "cs", "fr", "es", "en"]) {
    const response = await request("type=language&locale=" + locale);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/csv/i);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal(response.headers.get("x-feed-state"), "translation");
    assert.equal(response.headers.get("content-language"), locale);
    assert.equal(response.headers.get("x-feed-items"), "1");
    assert.equal(response.headers.get("x-feed-missing"), "0");
    assert.equal(await response.text(), csv);
    assert.equal(calls.at(-1).type, "language");
    assert.equal(calls.at(-1).locale, locale);
  }
  assert.equal(calls.length, 5);
});

test("each enabled EUR country can use live stock with the existing DE feed setting", async () => {
  const { request, calls } = fixture({ enabled: true, delivery: ["DE"] });
  for (const [market, locale] of Object.entries(localeByMarket)) {
    const response = await request("type=country&market=" + market);
    assert.equal(response.status, 200, market);
    assert.equal(response.headers.get("content-language"), locale);
    assert.equal(response.headers.get("x-feed-state"), "enabled");
    assert.deepEqual(calls.at(-1), { market, type: "country", locale, active: true });
  }
  for (const options of [{ enabled: false }, { currency: "CHF" }, { currency: "CZK" }, { delivery: ["FR"] }]) {
    const paused = fixture(options);
    for (const market of Object.keys(localeByMarket)) {
      const response = await paused.request("type=country&market=" + market);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("x-feed-state"), "held");
      assert.equal(paused.calls.at(-1).active, false);
    }
  }
});

test("Meta CSV refuses other tenants and ambiguous or unsupported parameters before reading inventory", async () => {
  const { request, reads, calls } = fixture();
  assert.equal((await request("type=country&market=DE", "other-store")).status, 404);
  for (const query of [
    "", "type=language", "market=DE", "type=country", "type=language&market=DE",
    "type=country&locale=de", "type=country&market=DE&locale=de", "type=language&locale=de&market=DE",
    "type=country&market=US", "type=language&locale=it", "type=language&locale=constructor",
    "type=country&market=__proto__", "type=bad&market=DE", "type=country&market=DE&market=FR",
    "type=country&type=country&market=DE", "type=language&locale=de&locale=de",
    "type=country&market=CH&enabled=true", "type=country&market=CH&currency=CHF",
  ]) {
    assert.equal((await request(query)).status, 400, query);
  }
  assert.deepEqual(reads, []);
  assert.deepEqual(calls, []);
});

test("failed reads and rendering cannot publish partial Meta data or private errors", async () => {
  for (const fail of ["store", "settings", "inventory", "serializer"]) {
    const { request } = fixture({ fail });
    const response = await request("type=country&market=DE");
    assert.equal(response.status, 503, fail);
    assert.match(response.headers.get("retry-after"), /^[1-9]\d*$/);
    assert.doesNotMatch(await response.text(), /private-system-diagnostic|id,override/);
  }
});

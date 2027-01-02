import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as locales from "../lib/merchant-locales.ts";
import * as market from "../lib/kariv-meta-markets.ts";
import { KARIV_GLAMOUR_STORE_ID } from "../lib/tenant-ids.js";

const bucket = "meta-markets-" + KARIV_GLAMOUR_STORE_ID;
const kariv = { id: KARIV_GLAMOUR_STORE_ID, google_feed_label: "DE", owner_user_id: "owner" };
const germany = { ...market.newMarket("DE"), enabled: true, source: "2599781193846449" };
const secret = "private storage diagnostic";

function load(file, mocks) {
  const source = readFileSync(new URL(file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  compileFunction(outputText, ["exports", "require"])(exports, name => {
    assert.ok(Object.hasOwn(mocks, name), "Unexpected import " + name);
    return mocks[name];
  });
  return exports;
}

function setup({ userId = "owner", store = kariv, existing, failure } = {}) {
  const calls = { downloads: [], search: [], create: [], from: [], upload: [], refresh: [] };
  const files = new Map();
  let current = existing;
  const ok = data => ({ data, error: null });
  const bad = { data: null, error: { message: secret } };
  const storage = {
    async listBuckets(options) {
      calls.search.push(options);
      return failure === "search" ? bad : ok(current ? [current] : []);
    },
    async createBucket(name, options) {
      calls.create.push({ name, options });
      if (failure === "create") return bad;
      current = { name, public: options.public };
      return ok(current);
    },
    from(name) {
      calls.from.push(name);
      return {
        list: async () => failure === "list" ? bad : ok(Array.from(files.keys(), name => ({ name }))),
        download: async (path, options, parameters) => {
          calls.downloads.push({ path, options, parameters });
          return failure === "download" ? bad : ok(new Blob([files.get(path)]));
        },
        async upload(path, data, options) {
          calls.upload.push({ path, data, options });
          if (failure === "upload") return bad;
          files.set(path, data);
          return ok({ path });
        },
      };
    },
  };
  const settings = load("../lib/kariv-meta-settings.ts", {
    "server-only": {}, "@/lib/supabase-admin": { supabaseAdmin: { storage } },
    "@/lib/tenant-ids": { KARIV_GLAMOUR_STORE_ID }, "./kariv-meta-markets": market,
  });
  const { saveMetaMarket } = load("../app/dashboard/market/facebook/actions.ts", {
    "@clerk/nextjs/server": { auth: async () => ({ userId }) },
    "next/cache": { revalidatePath: path => calls.refresh.push(path) },
    "@/lib/get-current-store": { getCurrentStore: async () => store },
    "@/lib/merchant-locales": locales, "@/lib/kariv-meta-markets": market,
    "@/lib/kariv-meta-settings": settings,
  });
  return { ...settings, saveMetaMarket, calls, files };
}

test("authorization and checkout checks run before accessing any market storage", async () => {
  for (const context of [
    { userId: null }, { userId: "member" }, { store: { ...kariv, id: "other-tenant" } },
    { store: { ...kariv, google_feed_labels: ["FR", "CZ"] } },
  ]) {
    const { saveMetaMarket, calls } = setup(context);
    const result = await saveMetaMarket("DE", { ...germany, owner_user_id: "member", id: kariv.id });
    assert.ok(result.error);
    assert.ok(Object.values(calls).every(items => items.length === 0));
  }
});

test("market controls cannot enable foreign shipping, inject file paths or change the live currency", async () => {
  const { saveMetaMarket, calls } = setup();
  for (const code of market.markets.filter(code => code !== "DE")) {
    const enabled = { ...market.newMarket(code), enabled: true };
    assert.equal(market.validMarket(code, enabled), false);
    assert.equal(market.canSell(code, true, enabled), false);
    assert.ok((await saveMetaMarket(code, enabled)).error);
  }
  assert.equal(market.canSell("DE", false, germany), false);
  assert.equal(market.canSell("DE", true, germany), true);
  assert.equal(market.canSell("DE", true, { ...germany, currency: "CHF" }), false);
  for (const code of ["../DE", "de", "constructor", "__proto__", null]) {
    assert.ok((await saveMetaMarket(code, germany)).error);
  }
  for (const change of [{ currency: "CHF" }, { currency: "CZK" }, { locale: "es" }, { locale: "toString" },
    { enabled: "true" }, { source: "../bad" }, { source: "https://example.com" }, { revision: "bad" }]) {
    assert.ok((await saveMetaMarket("DE", { ...germany, ...change })).error);
  }
  assert.ok(Object.values(calls).every(items => items.length === 0));
  assert.equal(market.validMarket("CH", { ...market.newMarket("CH"), locale: "fr", currency: "CHF" }), true);
  assert.equal(market.validMarket("CZ", { ...market.newMarket("CZ"), currency: "CZK" }), true);
});

test("first save provisions private Kariv JSON storage and re-reads the persisted market", async () => {
  const { saveMetaMarket, readMarkets, calls, files } = setup();
  const initial = await readMarkets();
  assert.equal(calls.create.length, 0);
  for (const code of market.markets) assert.deepEqual(initial[code], market.newMarket(code));
  const { saved } = await saveMetaMarket("DE", { ...germany, hidden: secret });
  assert.ok(saved?.revision);
  assert.deepEqual(saved, { ...germany, revision: saved.revision });
  assert.deepEqual(JSON.parse(files.get("DE.json")), saved);
  assert.deepEqual((await readMarkets()).DE, saved);
  assert.deepEqual(calls.create, [{ name: bucket, options: {
    public: false, fileSizeLimit: 2048, allowedMimeTypes: ["application/json"],
  } }]);
  assert.ok(calls.search.length > 0 && calls.search.every(options => options.search === bucket));
  assert.ok(calls.from.length > 0 && calls.from.every(name => name === bucket));
  assert.deepEqual(calls.upload[0].options, { upsert: false, cacheControl: "0", contentType: "application/json" });
  assert.deepEqual(calls.refresh, ["/dashboard/market/facebook"]);
});

test("an outdated dashboard cannot overwrite a saved revision", async () => {
  const { saveMetaMarket, calls, readMarket } = setup();
  const { saved } = await saveMetaMarket("DE", germany);
  const conflict = await saveMetaMarket("DE", { ...germany, enabled: false });
  assert.match(conflict.error, /changed|refresh/i);
  assert.deepEqual(await readMarket("DE"), saved);
  assert.equal(calls.upload.length, 1);
  assert.equal(calls.refresh.length, 1);
  const next = await saveMetaMarket("DE", { ...saved, enabled: false });
  assert.equal(next.saved.enabled, false);
  assert.equal(calls.upload[1].options.upsert, true);
});

test("public buckets, partial reads and storage failures never leak diagnostics or report a successful save", async () => {
  for (const failure of ["public", "create", "search", "list", "download", "upload", "invalid", "oversize"]) {
    const existing = failure === "create" ? undefined : { name: bucket, public: failure === "public" };
    const { saveMetaMarket, files, calls } = setup({ existing, failure });
    if (failure === "download") files.set("DE.json", JSON.stringify(germany));
    if (failure === "invalid") files.set("DE.json", JSON.stringify({ ...germany, currency: "CHF" }));
    if (failure === "oversize") files.set("DE.json", JSON.stringify({ ...germany, large: "x".repeat(2050) }));
    const result = await saveMetaMarket("DE", germany);
    assert.ok(result.error && !result.saved, failure);
    assert.ok(!JSON.stringify(result).includes(secret));
    assert.equal(calls.refresh.length, 0);
    if (failure !== "upload") assert.equal(calls.upload.length, 0);
    if (failure === "public") assert.equal(calls.from.length, 0);
  }
});

test("each in-place edit checks fresh storage instead of reading a cached stock setting", async () => {
  const { saveMetaMarket, readMarket, calls } = setup();
  const first = await saveMetaMarket("DE", germany);
  const second = await saveMetaMarket("DE", { ...first.saved, source: "2640883449668583" });
  assert.equal((await readMarket("DE")).source, second.saved.source);
  assert.ok(calls.downloads.length >= 4);
  assert.ok(calls.downloads.every(d => d.options.cacheNonce && d.parameters.cache === "no-store"));
  assert.equal(new Set(calls.downloads.map(d => d.options.cacheNonce)).size, calls.downloads.length);
});

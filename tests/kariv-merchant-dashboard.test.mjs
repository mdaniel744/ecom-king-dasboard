import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as locales from "../lib/merchant-locales.ts";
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

test("the dashboard exposes one copyable public German feed URL even before hydration or outside production", () => {
  const { SettingsForm } = load("../app/dashboard/settings/settings-form.tsx", {
    "@/components/ui/card": { Card: "section", CardTitle: "h2", CardHeader: "header", CardContent: "div" },
    "@/components/ui/button": { Button: "button" },
    "@/components/ui/input": { Input: "input" },
  });
  const html = renderToStaticMarkup(createElement(SettingsForm, {
    store: { ...kariv, google_feed_labels: ["DE", "CZ"], google_content_language: "en", enabled_locales: ["de", "cs"] },
    section: "xml-feed-urls",
  }));
  const url = `https://mycontainergmbh.com/api/feeds/${kariv.id}/google.xml?market=DE&amp;locale=de`;
  assert.equal(html.match(/<input\b/g)?.length, 1);
  assert.ok(html.includes(`value="${url}"`));
  assert.ok(html.includes(`href="${url}"`));
  assert.match(html, />Copy<\/button>/);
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

test("Kariv settings preserve former API source credentials and other stores can still edit theirs", async () => {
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

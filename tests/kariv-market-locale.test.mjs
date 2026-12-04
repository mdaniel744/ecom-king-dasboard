import test from "node:test";
import assert from "node:assert/strict";
import { resolveRequestedStorefrontMarket } from "../lib/merchant-locales.ts";
import { KARIV_GLAMOUR_STORE_ID } from "../lib/tenant-ids.js";

const kariv = {
  id: KARIV_GLAMOUR_STORE_ID,
  google_content_language: "en",
  google_feed_label: "DE",
  google_feed_labels: ["DE", "CZ"],
  locale_markets: { en: "DE", de: "DE", cs: "CZ" },
};

test("new Kariv prices and orders use the German market, including when no locale is specified", () => {
  for (const locale of [undefined, "de", "de-DE"]) {
    assert.equal(resolveRequestedStorefrontMarket(kariv, locale), "DE");
    assert.equal(resolveRequestedStorefrontMarket(kariv, locale, "CZ"), null);
  }
  for (const locale of ["en", "cs", "fr"]) assert.equal(resolveRequestedStorefrontMarket(kariv, locale), null);
  assert.equal(resolveRequestedStorefrontMarket({ ...kariv, google_feed_labels: ["CZ"] }), null);
});

test("other tenants keep the generic explicit-market behavior", () => {
  const other = { ...kariv, id: "00000000-0000-4000-8000-000000000999" };
  assert.equal(resolveRequestedStorefrontMarket(other, "en", "CZ"), "CZ");
});

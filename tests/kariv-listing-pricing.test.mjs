import test from "node:test";
import assert from "node:assert/strict";
import { karivImportFields, karivListingPriceError } from "../lib/kariv-listing-pricing.mjs";

const historic = { id: "abc", currency: "CZK", price: 23500, sale_price: 22000, status: "active",
  stock_quantity: 1, dealer_user_id: "dealer", brand_id: "brand-id", images: ["first.jpg"] };

test("new Kariv uploads default to EUR, foreign currencies are rejected", () => {
  assert.equal(karivImportFields({ name: "Watch" }, null).currency, "EUR");
  assert.equal(karivImportFields({ name: "Watch", currency: " " }, null).currency, "EUR");
  assert.equal(karivListingPriceError({ ...historic, currency: "EUR" }), null);
  assert.match(karivListingPriceError(historic), /EUR/);
});

test("unrelated imports preserve historic amount, dealer, inventory, images and status", () => {
  const next = karivImportFields({ name: "New title", currency: "", status: "" }, historic);
  assert.deepEqual(next, { ...historic, name: "New title" });
  assert.equal(karivListingPriceError(next, historic), null);
  const newBrand = karivImportFields({ name: "New title", brand_slug: "new-brand" }, historic);
  assert.equal(newBrand.brand_id, undefined);
  assert.equal(newBrand.brand_slug, "new-brand");
});

test("foreign listings can remain active or move to draft; price edits or republication require EUR", () => {
  assert.equal(karivListingPriceError({ ...historic, status: "draft" }, historic), null);
  assert.match(karivListingPriceError(historic, { ...historic, status: "draft" }), /EUR/);
  for (const change of [{ currency: "CHF" }, { price: 1000 }, { sale_price: null }]) {
    assert.match(karivListingPriceError({ ...historic, ...change }, historic), /EUR/);
  }
});

test("explicit EUR repricing cannot reuse the legacy regular or sale amount", () => {
  const converted = { ...historic, currency: "EUR" };
  assert.match(karivListingPriceError(converted, historic), /regular price/);
  assert.match(karivListingPriceError({ ...converted, price: 950 }, historic), /sale price/);
  assert.match(karivListingPriceError({ ...converted, price: null, sale_price: null }, historic), /regular price/);
  assert.equal(karivListingPriceError({ ...converted, price: 950, sale_price: 900 }, historic), null);
  assert.equal(karivListingPriceError({ ...converted, price: 950, sale_price: null }, historic), null);
  assert.equal(karivImportFields({ price: 950, currency: "EUR", sale_price: null }, historic).sale_price, null);
});

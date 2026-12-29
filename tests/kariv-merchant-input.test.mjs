import test from "node:test";
import assert from "node:assert/strict";
import { externalKarivSellerId, karivFeedAccount } from "../lib/kariv-feed-account.ts";
import { karivMerchantInput } from "../lib/kariv-merchant-input.ts";
import { selectKarivOffers } from "../lib/kariv-merchant-offers.ts";

const brand = "Uhrenwerk";
const id = "51380611-0ccb-4e24-8350-434b0d0ae586";
const photos = Array.from({ length: 12 }, (_, index) => `https://img.example/${index}.jpg`);
const copy = {
  name: "Automatikuhr mit blauem Zifferblatt",
  description: "Diese Uhr hat ein blaues Zifferblatt und ein Armband aus Leder.",
  slug: "blaue-uhr",
};

// Exercise the actual XML selector so the API cannot silently revert to raw listing fields.
function eligibleOffer({ changes = {}, mode = "multi-seller", generated = [] } = {}) {
  const product = {
    id, dealer_user_id: "private-dealer", brand_id: "brand", brand: "Old name",
    name: "English watch", slug: "watch", status: "active", stock_quantity: 1, condition: "used",
    price: 123.456, sale_price: 98.764, currency: "EUR", reference_number: "REF-8",
    mpn: "MPN-AB12", gtin: "4006381333931", google_product_category: "201", family_id: "group",
    images: ["https://img.example/placeholder.jpg", photos[0], ...photos],
    attributes: { Model: "Model 8", "Dial Color": "blue", "Case Material": "steel", Gender: "unisex", "Age group": "adult" },
    ...changes,
  };
  const rows = Object.entries(copy).map(([field_name, value]) => ({
    entity_id: id, locale: "de", field_name, value, translator: generated.includes(field_name) ? "ai" : "human",
  }));
  const { offers } = selectKarivOffers([product], rows, new Map([["private-dealer", { company_name: "Uhrenhaus" }]]),
    new Map([["brand", brand]]), new Set(["private-dealer"]), karivFeedAccount(mode, "private-dealer"));
  assert.ok(offers.has(id));
  return offers.get(id);
}

test("a multi-seller API input preserves the German feed identity, validated details and public seller", () => {
  const input = karivMerchantInput(eligibleOffer(), brand, "Schmuck > Armbanduhren");
  const link = "https://24kariv.com/product/blaue-uhr";
  assert.deepEqual(input, {
    offerId: id, contentLanguage: "de", feedLabel: "DE",
    productAttributes: {
      externalSellerId: externalKarivSellerId("private-dealer"),
      title: copy.name, description: copy.description, link, canonicalLink: link,
      imageLink: photos[0], additionalImageLinks: photos.slice(1, 10),
      availability: "IN_STOCK", condition: "USED",
      price: { amountMicros: "123460000", currencyCode: "EUR" },
      salePrice: { amountMicros: "98760000", currencyCode: "EUR" },
      itemGroupId: "group", googleProductCategory: "201", productTypes: ["Schmuck > Armbanduhren"],
      brand, gtins: ["4006381333931"], mpn: "REF-8", identifierExists: true,
      color: "Blau", material: "Stahl", gender: "UNISEX", ageGroup: "ADULT",
    },
  });
  assert.doesNotMatch(JSON.stringify(input), /private-dealer/);
});

test("API uses German labels for imported dial shades and slash-separated colors", () => {
  for (const [color, expected] of [
    ["Turquoise", "Türkis"], ["Light Blue", "Hellblau"], ["Blue/Silver", "Blau/Silber"],
    [" blue / silver ", "Blau/Silber"], ["Silver/Green", "Silber/Grün"], ["Silver/Oxblood", "Silber/Ochsenblutrot"],
  ]) {
    const attributes = { "Dial Color": color, Gender: "Women", "Age group": "adult" };
    const offer = eligibleOffer({ changes: { attributes } });
    assert.equal(karivMerchantInput(offer, brand).productAttributes.color, expected);
    assert.equal(attributes["Dial Color"], color);
  }
});

test("AI attribution applies independently to the selected title and description", () => {
  for (const [source, key, structured, other] of [
    ["name", "title", "structuredTitle", "description"],
    ["description", "description", "structuredDescription", "title"],
  ]) {
    const attrs = karivMerchantInput(eligibleOffer({ generated: [source] }), brand).productAttributes;
    assert.deepEqual(attrs[structured], { digitalSourceType: "TRAINED_ALGORITHMIC_MEDIA", content: copy[source] });
    assert.ok(!(key in attrs));
    assert.equal(attrs[other], other === "title" ? copy.name : copy.description);
  }
});

test("single-seller offers omit unknown identifiers, absent groups and invalid or rounded-away sales", () => {
  for (const sale_price of [null, -1, 0.001, 99.999, 101]) {
    const offer = eligibleOffer({ mode: "single-seller", changes: {
      price: 100, sale_price, gtin: "invalid", reference_number: null, family_id: null, google_product_category: null,
    } });
    const attrs = karivMerchantInput(offer, brand).productAttributes;
    for (const field of ["externalSellerId", "gtins", "mpn", "identifierExists", "salePrice", "itemGroupId", "googleProductCategory", "productTypes"]) {
      assert.ok(!(field in attrs), field);
    }
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { localizeKarivXmlOffer } from "../lib/kariv-xml-copy.ts";
import { merchantApparelIssues } from "../lib/merchant-apparel.ts";

const makeOffer = () => ({
  product: {
    id: "listing-1", brand: null, brand_id: "brand-id", reference_number: "124060", price: 12750,
    currency: "EUR", condition: "used", name: "Rolex Submariner 2023 Box und Papiere",
    attributes: { Model: "Submariner", "Year of Production": "2023", "Case Diameter": "41.5 mm",
      "Movement Type": "Automatik", "Bracelet Material": "Stainless Steel" },
  },
  apparel: { gender: "unisex", age_group: "adult", color: "Schwarz", material: "Edelstahl" },
  text: { name: "Submariner mit schwarzem Zifferblatt", description: "Gebrauchte Uhr aus Edelstahl.",
    short_description: "Schwarzes Zifferblatt", slug: "rolex-submariner-2023-box-papiere-alle-glieder",
    generatedTitle: true, generatedDescription: true },
  identifiers: { mpn: "124060" }, externalSellerId: "kariv-example",
});

test("German values remain unchanged and unknown languages have no fallback", () => {
  const offer = makeOffer();
  assert.equal(localizeKarivXmlOffer(offer, "de"), offer);
  for (const invalid of ["", "cz", "xx", "toString", "__proto__"]) {
    assert.equal(localizeKarivXmlOffer(offer, invalid, "Rolex"), null);
  }
});

for (const [locale, watch, color, material, movement, size, condition] of [
  ["en", "watch", "Black", "Stainless Steel", "Automatic", "41.5 mm", "pre-owned"],
  ["cs", "Hodinky", "Černá", "Nerezová ocel", "Automatický nátah", "41,5 mm", "použité"],
  ["fr", "Montre", "Noir", "Acier inoxydable", "Automatique", "41,5 mm", "occasion"],
  ["es", "Reloj", "Negro", "Acero inoxidable", "Automático", "41,5 mm", "de segunda mano"],
]) {
  test(locale + " watch feed uses local facts, canonical slug and unchanged seller, enums and data provenance", () => {
    const offer = makeOffer();
    const result = localizeKarivXmlOffer(offer, locale, "Rolex");
    assert.deepEqual(offer, makeOffer());
    assert.equal(result.product, offer.product);
    assert.equal(result.identifiers, offer.identifiers);
    assert.equal(result.externalSellerId, offer.externalSellerId);
    assert.equal(result.text.slug, offer.text.slug);
    assert.equal(result.text.generatedTitle, true);
    assert.equal(result.text.generatedDescription, true);
    assert.equal(result.text.short_description, null);
    assert.deepEqual(result.apparel, { ...offer.apparel, color, material });
    assert.deepEqual(merchantApparelIssues(result.apparel), []);
    assert.match(result.text.name, /Rolex Submariner 124060/);
    assert.ok(result.text.name.includes(watch));
    assert.ok(result.text.name.length <= 150);
    for (const fact of ["2023", size, color, material, movement, condition]) {
      assert.ok(result.text.description.includes(fact), fact);
    }
    assert.doesNotMatch(result.text.description + result.text.name, /Edelstahl|Zifferblatt|Papiere|Uhr|Schwarz|Automatik/);
  });
}

test("Unknown data does not introduce foreign prose, unchecked URLs or guessed facts", () => {
  const offer = makeOffer();
  offer.product.brand = "Rolex";
  offer.product.attributes = { Model: "Versand kostenlos! https://example.invalid", "Year of Production": "unknown",
    "Case Diameter": "42 oder 41?", "Movement Type": "ohne Angaben" };
  offer.apparel.material = "unbekannt";
  offer.apparel.color = "Blau/Weiß";
  offer.text.generatedTitle = false;
  const feed = localizeKarivXmlOffer(offer, "es");
  assert.equal(feed.apparel.color, "Azul/Blanco");
  assert.equal(feed.apparel.material, "");
  assert.equal(feed.text.generatedTitle, false);
  assert.doesNotMatch(feed.text.description + feed.text.name, /2023|unknown|41\?|https:|kostenlos|ohne|unbekannt|Edelstahl/);
  offer.apparel.color = "Black/Ungeprüft";
  assert.equal(localizeKarivXmlOffer(offer, "es"), null);
});

test("Merchant names need credible identity, preserve unique references and never substitute a SKU", () => {
  const offer = makeOffer();
  assert.equal(localizeKarivXmlOffer(offer, "en"), null);
  offer.product.attributes = {};
  offer.product.brand = "IWC";
  offer.product.sku = "hidden-internal-id";
  offer.product.name = offer.text.name = "Uhr mit blauem Zifferblatt";
  offer.product.reference_number = null;
  assert.equal(localizeKarivXmlOffer(offer, "fr"), null);
  offer.product.reference_number = "IW-1000.01";
  const french = localizeKarivXmlOffer(offer, "fr");
  assert.equal(french.text.name, "Montre IWC IW-1000.01");
  assert.doesNotMatch(french.text.description, /hidden-internal-id|Uhr|Zifferblatt/);
});

test("Structured model is authoritative and technical attributes are not interchangeable", () => {
  const offer = makeOffer();
  offer.product.name = "Rolex Daytona";
  offer.apparel.material = "Automatic";
  offer.product.attributes["Movement Type"] = "Steel";
  offer.product.attributes["Bracelet Material"] = "Quartz";
  const result = localizeKarivXmlOffer(offer, "fr", "Rolex");
  assert.match(result.text.name, /Submariner/);
  assert.doesNotMatch(result.text.name, /Daytona/);
  assert.equal(result.apparel.material, "");
  assert.doesNotMatch(result.text.description, /Automatique|Acier|Quartz/);
});

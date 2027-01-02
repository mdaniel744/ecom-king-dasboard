import assert from "node:assert/strict";
import test from "node:test";
import { buildMetaOverrides, metaDelivery } from "../lib/kariv-meta-overrides.ts";

function watch(id = "watch-1") {
  return {
    product: {
      id, reference_number: "124060", brand_id: "b1", currency: "EUR", price: 9700,
      sale_price: 9250.5, condition: "used", attributes: { Model: "Submariner" },
      slug: "original", dealer_user_id: "private-user", sku: "secret-sku",
    },
    apparel: { color: "Schwarz", material: "Edelstahl" },
    text: {
      name: 'Submariner "Date", 41 mm', description: "Schönes Zifferblatt.\r\nMit Box.",
      slug: "submariner-mit-box",
    },
    externalSellerId: "private-seller",
  };
}

function inventory(...items) {
  return {
    brands: new Map([["b1", "Rolex"]]),
    offers: new Map(items.map(item => [item.product.id, item])),
    dealers: new Map([["private-user", "private-company"]]),
  };
}

test("German localization keeps one Czech primary ID and escapes CSV without catalog internals", () => {
  const unknown = watch("unknown");
  unknown.apparel.color = "unverified";
  const input = inventory(watch(), unknown);
  const original = structuredClone(input);
  assert.deepEqual(buildMetaOverrides(input, "DE", "language", "de", true), {
    csv: 'id,override,title,description\r\nwatch-1,de_DE,"Submariner ""Date"", 41 mm","Schönes Zifferblatt. Mit Box. ' + metaDelivery.de + '"\r\n',
    count: 1, missing: 0,
  });
  assert.deepEqual(buildMetaOverrides(input, "DE", "country", "de", true), {
    csv: 'id,override,price,sale_price,availability,link\r\nwatch-1,DE,"9700.00 EUR","9250.50 EUR","in stock",https://24kariv.com/product/submariner-mit-box\r\n',
    count: 1, missing: 0,
  });
  assert.deepEqual(input, original);
});

test("language overrides are shared across markets and include no stock or price fields", () => {
  const input = inventory(watch());
  for (const [market, locale, code, color, delivery] of [
    ["AT", "de", "de_DE", "Schönes", "Der Händler übernimmt alle Schweizer Einfuhrkosten."],
    ["CZ", "cs", "cs_CZ", "Černá", "Veškeré náklady na dovoz do Švýcarska hradí prodejce."],
    ["FR", "fr", "fr_XX", "Noir", "Le vendeur prend en charge tous les frais d’importation en Suisse."],
    ["ES", "es", "es_XX", "Negro", "El vendedor cubre todos los gastos de importación a Suiza."],
    ["CH", "fr", "fr_XX", "Noir", "Le vendeur prend en charge tous les frais d’importation en Suisse."],
    ["CH", "en", "en_XX", "Black", "The dealer covers all Swiss import charges."],
  ]) {
    const { csv } = buildMetaOverrides(input, market, "language", locale, false);
    assert.ok(csv.startsWith("id,override,title,description\r\nwatch-1," + code + ","));
    assert.ok(csv.includes(color));
    assert.ok(csv.includes(delivery));
    assert.ok(csv.includes(metaDelivery[locale]));
    assert.ok(csv.includes("Ceut") && csv.includes("Melill"));
    assert.doesNotMatch(csv, /price|stock|https:|EUR|secret|private/);
  }
  assert.equal(buildMetaOverrides(input, "DE", "language", "de", true).csv,
    buildMetaOverrides(input, "AT", "language", "de", false).csv);
});

test("paused and planned markets explicitly suppress availability, keeping EUR and the selected language", () => {
  const input = inventory(watch());
  for (const [country, locale] of [["DE", "de"], ["AT", "de"], ["FR", "fr"], ["ES", "es"], ["CZ", "cs"], ["CH", "de"], ["CH", "fr"]]) {
    const prefix = locale === "de" ? "" : "/" + locale;
    const active = buildMetaOverrides(input, country, "country", locale, true);
    assert.equal(active.csv.split("\r\n")[1], "watch-1," + country + ',"9700.00 EUR","9250.50 EUR","in stock",https://24kariv.com' + prefix + "/product/submariner-mit-box");
    const { csv } = buildMetaOverrides(input, country, "country", locale, false);
    assert.equal(csv.split("\r\n")[1], "watch-1," + country + ',"9700.00 EUR","9250.50 EUR","out of stock",https://24kariv.com' + prefix + "/product/submariner-mit-box");
  }
});

test("missing target copy is counted and hidden without falling back to the primary language", () => {
  const item = watch();
  item.text.description = " \n ";
  const input = inventory(item);
  assert.deepEqual(buildMetaOverrides(input, "DE", "language", "de", true), {
    csv: "id,override,title,description\r\n", count: 0, missing: 1,
  });
  for (const enabled of [true, false]) {
    assert.deepEqual(buildMetaOverrides(input, "DE", "country", "de", enabled), {
      csv: 'id,override,price,sale_price,availability,link\r\nwatch-1,DE,"9700.00 EUR","9250.50 EUR","out of stock",\r\n',
      count: 1, missing: 1,
    });
  }
});

test("non-discounts are omitted, and invalid currency, stock snapshots or locales are never silently published", () => {
  const item = watch();
  const input = inventory(item);
  const render = () => buildMetaOverrides(input, "DE", "country", "de", true);
  for (const value of [undefined, null, -4, 0, 9700, 9701, NaN, Infinity, 9699.999]) {
    item.product.sale_price = value;
    assert.match(render().csv, /"9700\.00 EUR",,"in stock"/);
  }
  item.product.currency = "CHF";
  assert.throws(render, /price/);
  item.product.currency = "EUR";
  for (const price of [NaN, Infinity, 0, -2, null, 0.001]) {
    item.product.price = price;
    assert.throws(render, /price/);
  }
  for (const args of [["DE", "language", "toString"], ["DE", "language", "cz"], ["CH", "combined", "fr"], ["US", "country", "en"]]) {
    assert.throws(() => buildMetaOverrides(inventory(watch()), ...args, true), /Unsupported/);
  }
  assert.throws(() => buildMetaOverrides(inventory(watch("=1+1")), "DE", "country", "de", true), /identifier/);
});

test("spreadsheet-safe copy preserves Unicode, maximum lengths, the shipping note and canonical links", () => {
  const item = watch();
  item.text.name = '\t=NOW()';
  item.text.description = "\n @Watch";
  item.text.slug = "//evil.invalid";
  const input = inventory(item);
  const language = () => buildMetaOverrides(input, "DE", "language", "de", true).csv;
  assert.ok(language().includes(",'=NOW(),\"'@Watch " + metaDelivery.de + "\""));
  assert.match(buildMetaOverrides(input, "DE", "country", "de", true).csv, /https:\/\/24kariv\.com\/product\/original\r\n$/);
  item.text.name = "⌚".repeat(250);
  item.text.description = "🕰".repeat(5500);
  const [, , title, ...pieces] = language().split("\r\n")[1].split(",");
  const description = pieces.join(",");
  assert.equal(Array.from(title).length, 200);
  assert.equal(Array.from(description.slice(1, -1)).length, 5000);
  assert.ok(description.endsWith(metaDelivery.de + '"'));
  assert.ok(description.isWellFormed());
});

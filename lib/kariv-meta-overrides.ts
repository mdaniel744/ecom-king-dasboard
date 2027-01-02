import { karivProductUrl } from "./kariv-product-url.ts";
import { selectKarivXmlOffers } from "./kariv-xml-copy.ts";

type Inventory = Parameters<typeof selectKarivXmlOffers>[0];

const languages = { de: "de_DE", cs: "cs_CZ", fr: "fr_XX", es: "es_XX", en: "en_XX" } as const;

// Primary XML and shared language overrides must describe the same service.
export const metaDelivery = {
  de: "Kostenloser versicherter Versand nach Deutschland, Tschechien, Österreich, Frankreich (nur europäisches Staatsgebiet), Spanien (außer Kanaren, Ceuta und Melilla) und in die Schweiz. Der Händler übernimmt alle Schweizer Einfuhrkosten.",
  cs: "Pojištěná doprava zdarma do Česka, Německa, Rakouska, evropské části Francie, Španělska (kromě Kanárských ostrovů, Ceuty a Melilly) a Švýcarska. Veškeré náklady na dovoz do Švýcarska hradí prodejce.",
  fr: "Livraison assurée gratuite en France métropolitaine, en Allemagne, en Tchéquie, en Autriche, en Espagne (hors Canaries, Ceuta et Melilla) et en Suisse. Le vendeur prend en charge tous les frais d’importation en Suisse.",
  es: "Envío asegurado gratuito a España (excepto Canarias, Ceuta y Melilla), Alemania, Chequia, Austria, Francia metropolitana y Suiza. El vendedor cubre todos los gastos de importación a Suiza.",
  en: "Free insured delivery to Germany, the Czech Republic, Austria, metropolitan France, Spain (excluding the Canary Islands, Ceuta and Melilla) and Switzerland. The dealer covers all Swiss import charges.",
} satisfies Record<keyof typeof languages, string>;

// One logical line per watch. Protect text opened in spreadsheets as well as
// escaping CSV delimiters. Identifiers are validated separately and never rewritten.
function copy(value: string, limit: number) {
  const clean = value.replace(/[\s\p{Cc}]+/gu, " ").trim();
  const safe = /^[\p{Cf}\s]*[=+\-@＝＋－＠]/u.test(clean) ? "'" + clean : clean;
  return Array.from(safe).slice(0, limit).join("").trimEnd();
}

function csvRow(fields: string[]) {
  return fields.map(value => /[",;\s]/u.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value).join(",");
}

/** Overrides can only describe a watch in the Czech primary feed. A language
 * feed applies across countries and never changes the sellable inventory.
 * Country rows explicitly suppress unavailable watches so Meta cannot fall
 * back to in-stock values from the primary feed for an unserved destination. */
export function buildMetaOverrides(
  inventory: Inventory,
  market: string,
  type: "country" | "language",
  locale: string,
  enabled: boolean,
) {
  if (!["DE", "FR", "ES", "AT", "CH", "CZ"].includes(market) ||
      !Object.hasOwn(languages, locale) || (type !== "country" && type !== "language")) {
    throw new Error("Unsupported Meta catalog localization.");
  }
  const languageCode = languages[locale as keyof typeof languages];
  const delivery = metaDelivery[locale as keyof typeof languages];
  const primary = selectKarivXmlOffers(inventory, "cs");
  const localized = locale === "cs" ? primary : selectKarivXmlOffers(inventory, locale);
  const lines = [type === "language" ? "id,override,title,description" : "id,override,price,sale_price,availability,link"];
  let missing = 0;

  for (const [id, { product }] of primary) {
    if (id !== product.id || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(id)) {
      throw new Error("Invalid Meta catalog identifier.");
    }
    const offer = localized.get(id);
    const title = copy(offer?.text.name || "", 200);
    const description = copy(offer?.text.description || "", 5000 - delivery.length - 1);
    const translated = Boolean(offer && title && description);
    if (!translated) missing++;
    if (type === "language") {
      if (translated) lines.push(csvRow([id, languageCode, title, description + " " + delivery]));
      continue;
    }

    // Kariv's public prices already include tax. No conversion or markup.
    const price = product.price?.toFixed(2);
    if (product.currency?.trim().toUpperCase() !== "EUR" || !price ||
        !Number.isFinite(product.price) || Number(price) <= 0) {
      throw new Error("Invalid Meta catalog price.");
    }
    const sale = product.sale_price?.toFixed(2);
    const salePrice = sale && Number(sale) > 0 && Number(sale) < Number(price) ? sale + " EUR" : "";
    const base = translated ? karivProductUrl(product, offer?.text.slug) : "";
    const link = !base || locale === "de" ? base : "https://24kariv.com/" + locale + new URL(base).pathname;
    const availability = enabled === true && translated ? "in stock" : "out of stock";
    lines.push(csvRow([id, market, price + " EUR", salePrice, availability, link]));
  }
  return { csv: lines.join("\r\n") + "\r\n", count: lines.length - 1, missing };
}

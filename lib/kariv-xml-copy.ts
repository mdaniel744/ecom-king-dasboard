import type { Product } from "./types.ts";
import type { loadKarivXmlInventory } from "./kariv-feed-inventory.ts";
import type { MerchantApparelValues } from "./merchant-apparel.ts";
import type { TranslatedFields } from "./merchant-translations.ts";

type WatchOffer = { product: Product; text: TranslatedFields; apparel: MerchantApparelValues };

type XmlInventory = Pick<Awaited<ReturnType<typeof loadKarivXmlInventory>>, "offers" | "brands">;

// The dashboard and RSS endpoint use precisely the same language eligibility.
export function selectKarivXmlOffers(inventory: XmlInventory, locale: string) {
  if (locale === "de") return inventory.offers;
  const localized: XmlInventory["offers"] = new Map();
  for (const [id, offer] of inventory.offers) {
    const copy = localizeKarivXmlOffer(offer, locale,
      inventory.brands.get(offer.product.brand_id || "") || offer.product.brand);
    if (copy) localized.set(id, copy);
  }
  return localized;
}

// Same watch families and display vocabulary as 24kariv.com's productEdition
// and attributeLabels. Never copy free-form German descriptions into a new
// language, or infer a watch's properties from another item of that model.
const families = [
  'Royal Oak Offshore', 'Royal Oak Concept', 'Royal Oak', 'Code 11.59', 'Millenary',
  'Superocean Heritage', 'Superocean', 'Super Avenger', 'Top Time', 'Super Chronomat', 'Chronomat',
  'Super AVI', 'Classic AVI', 'Navitimer Premier', 'Navitimer', 'Lady Premier', 'Premier', 'Aerospace', 'Avenger', 'Endurance Pro',
  'Santos de Cartier', 'Santos', 'Panthère de Cartier', 'La Panthère', 'Panthère', 'Ballon Bleu', 'Ballon Blanc',
  'Baignoire', 'Rotonde de Cartier', 'Pasha de Cartier', 'Pasha', 'Tortue', 'Crash', 'Coussin de Cartier', 'Coussin',
  'Tank Must', 'Tank Basculante', 'Tank Louis Cartier', 'Tank Solo', 'Tank Américaine', 'Tank Française', 'Tank Cintrée',
  'Tank Vermeil', 'Tank MC', 'Tank', 'Cartier Privé', 'Clé de Cartier',
  'Spirit of Big Bang', 'Big Bang', 'Classic Fusion', 'Square Bang',
  'Submariner No-Date', 'Submariner Date', 'Submariner', 'GMT-Master II', 'GMT-Master', 'Day-Date', 'Yacht-Master II',
  'Yacht-Master', 'Oyster Perpetual', 'Lady-Datejust', 'Datejust', 'Sea-Dweller', 'Deepsea',
  'Explorer II', 'Explorer', 'Sky-Dweller', 'Land-Dweller', 'Air-King', 'Cosmograph Daytona', 'Daytona', 'Milgauss',
  'Perpetual 1908', '1908', 'Oysterdate Precision', 'Cellini',
  'Speedmaster Professional', 'Speedmaster Moonwatch', 'Speedmaster Dark Side of the Moon', 'Speedmaster Chronoscope',
  'Speedmaster', 'Seamaster Diver 300M', 'Seamaster Aqua Terra', 'Seamaster Planet Ocean', 'Seamaster Ultra Deep',
  'Seamaster Railmaster', 'Seamaster 300', 'Seamaster', 'De Ville', 'Ladymatic', 'Constellation',
  'Twenty~4', 'Aquanaut Travel Time', 'Aquanaut Luce', 'Aquanaut', 'Nautilus Travel Time', 'Nautilus', 'Golden Ellipse',
  'Calatrava', 'Cubitus', 'World Time', 'Travel Time', 'Gondolo', 'Grand Complications', 'Complications',
  'Black Bay', 'Pelagos FXD', 'Pelagos', 'Royal', 'Ranger', 'Heritage Chrono', 'Tudor 1926', 'North Flag',
  'Octo Finissimo', 'Octo Roma', 'Octo', 'Serpenti', 'Bvlgari Bvlgari', 'Diagono',
  'Evolution 9', 'Heritage', 'Elegance', 'Sport', 'Spring Drive',
  'Reverso', 'Master Ultra Thin', 'Master Control', 'Master Compressor', 'Polaris', 'Duomètre', 'Rendez-Vous',
  'Portugieser', 'Ingenieur', 'Portofino', 'Aquatimer', 'Da Vinci', 'Big Pilot', 'Pilot’s Watch',
  'Carrera', 'Monaco', 'Aquaracer', 'Autavia', 'Formula 1', 'Link', 'Luminor Marina', 'Luminor', 'Radiomir',
  'Submersible', 'Laureato', 'Gyromatic', '1966', 'Bridges',
];

type Labels = [string, string, string, string, string]; // en, de, cs, fr, es
const colors: Labels[] = [
  ["Black", "Schwarz", "Černá", "Noir", "Negro"],
  ["Blue", "Blau", "Modrá", "Bleu", "Azul"],
  ["Green", "Grün", "Zelená", "Vert", "Verde"],
  ["Gray", "Grau", "Šedá", "Gris", "Gris"],
  ["Silver", "Silber", "Stříbrná", "Argenté", "Plateado"],
  ["White", "Weiß", "Bílá", "Blanc", "Blanco"],
  ["Brown", "Braun", "Hnědá", "Brun", "Marrón"],
  ["Champagne", "Champagner", "Šampaňská", "Champagne", "Champán"],
  ["Pink", "Rosa", "Růžová", "Rose", "Rosa"],
  ["Red", "Rot", "Červená", "Rouge", "Rojo"],
  ["Violet", "Violett", "Fialová", "Violet", "Violeta"],
  ["Orange", "Orange", "Oranžová", "Orange", "Naranja"],
  ["Yellow", "Gelb", "Žlutá", "Jaune", "Amarillo"],
  ["Mother of Pearl", "Perlmutt", "Perleť", "Nacre", "Nácar"],
  ["Skeleton", "Skelettiert", "Skeleton", "Squeletté", "Esqueleto"],
  ["Beige", "Beige", "Béžová", "Beige", "Beige"],
  ["Gold", "Gold", "Zlato", "Or", "Oro"],
  ["Anthracite", "Anthrazit", "Antracitová", "Anthracite", "Antracita"],
  ["Meteorite", "Meteorit", "Meteorit", "Météorite", "Meteorito"],
  ["Turquoise", "Türkis", "Tyrkysová", "Turquoise", "Turquesa"],
  ["Burgundy", "Bordeauxrot", "Vínová", "Bordeaux", "Burdeos"],
  ["Salmon", "Lachsfarben", "Lososová", "Saumon", "Salmón"],
  ["Light Blue", "Hellblau", "Světle modrá", "Bleu clair", "Azul claro"],
  ["Dark Blue", "Dunkelblau", "Tmavě modrá", "Bleu foncé", "Azul oscuro"],
  ["Navy Blue", "Marineblau", "Námořnická modrá", "Bleu marine", "Azul marino"],
  ["Oxblood", "Ochsenblutrot", "Tmavě červená", "Rouge sang de bœuf", "Rojo sangre de toro"],
  ["Bronze", "Bronze", "Bronzová", "Bronze", "Bronce"],
  ["Cream", "Creme", "Krémová", "Crème", "Crema"],
  ["Ivory", "Elfenbein", "Slonová kost", "Ivoire", "Marfil"],
];
const materials: Labels[] = [
  ["Gold", "Gold", "Zlato", "Or", "Oro"],
  ["Stainless Steel", "Edelstahl", "Nerezová ocel", "Acier inoxydable", "Acero inoxidable"],
  ["Steel", "Stahl", "Ocel", "Acier", "Acero"],
  ["Yellow Gold", "Gelbgold", "Žluté zlato", "Or jaune", "Oro amarillo"],
  ["Rose Gold", "Roségold", "Růžové zlato", "Or rose", "Oro rosa"],
  ["White Gold", "Weißgold", "Bílé zlato", "Or blanc", "Oro blanco"],
  ["Gold-plated", "Vergoldet", "Pozlacené", "Plaqué or", "Chapado en oro"],
  ["Platinum", "Platin", "Platina", "Platine", "Platino"],
  ["Titanium", "Titan", "Titan", "Titane", "Titanio"],
  ["Ceramic", "Keramik", "Keramika", "Céramique", "Cerámica"],
  ["Carbon", "Karbon", "Karbon", "Carbone", "Carbono"],
  ["Bronze", "Bronze", "Bronz", "Bronze", "Bronce"],
  ["Two-Tone", "Bicolor", "Bicolor", "Bicolore", "Bicolor"],
  ["Steel and Gold", "Stahl und Gold", "Ocel a zlato", "Acier et or", "Acero y oro"],
  ["Steel and Rose Gold", "Stahl und Roségold", "Ocel a růžové zlato", "Acier et or rose", "Acero y oro rosa"],
  ["Rubber", "Kautschuk", "Kaučuk", "Caoutchouc", "Caucho"],
  ["Leather", "Leder", "Kůže", "Cuir", "Piel"],
  ["Alligator Leather", "Alligatorleder", "Aligátoří kůže", "Cuir d’alligator", "Piel de aligátor"],
  ["Calf skin", "Kalbsleder", "Telecí kůže", "Cuir de veau", "Piel de becerro"],
  ["Crocodile skin", "Krokodilleder", "Krokodýlí kůže", "Cuir de crocodile", "Piel de cocodrilo"],
  ["Lizard skin", "Eidechsenleder", "Ještěrčí kůže", "Cuir de lézard", "Piel de lagarto"],
  ["Satin", "Satin", "Satén", "Satin", "Satén"],
  ["Textile", "Textil", "Textil", "Textile", "Textil"],
  ["Nylon", "Nylon", "Nylon", "Nylon", "Nailon"],
];
const movements: Labels[] = [
  ["Automatic", "Automatik", "Automatický nátah", "Automatique", "Automático"],
  ["Manual Winding", "Handaufzug", "Ruční nátah", "Remontage manuel", "Cuerda manual"],
  ["Quartz", "Quarz", "Quartz", "Quartz", "Cuarzo"],
  ["Mechanical", "Mechanisch", "Mechanický", "Mécanique", "Mecánico"],
];

function vocabulary(rows: Labels[], aliases: Record<string, string>) {
  const byName = new Map<string, Labels>();
  for (const row of rows) {
    for (const name of row.slice(0, 2)) byName.set(name.toLowerCase(), row);
  }
  for (const [alias, source] of Object.entries(aliases)) byName.set(alias, byName.get(source)!);
  return (value: string, index: number) => {
    const parts = value.split("/").map(part => byName.get(part.trim().toLowerCase())?.[index]);
    return parts.every(Boolean) ? parts.join("/") : "";
  };
}

const dialLabel = vocabulary(colors, {
  grey: "gray", purple: "violet", "mother-of-pearl": "mother of pearl", skeletonized: "skeleton",
  weiss: "white", gruen: "green", tuerkis: "turquoise", lachs: "salmon", weinrot: "burgundy",
});
const materialLabel = vocabulary(materials, {
  "gold and steel": "steel and gold", "steel & gold": "steel and gold", "gold & steel": "steel and gold",
  "stainless steel and gold": "steel and gold", "pink gold": "rose gold", rosegold: "rose gold",
  weissgold: "white gold", "alligator skin": "alligator leather", "calf leather": "calf skin",
  "crocodile leather": "crocodile skin",
});
const movementLabel = vocabulary(movements, {
  "self-winding": "automatic", "manual-winding": "manual winding", manual: "manual winding",
});

const editions = {
  en: { i: 0, watch: "watch", dial: "Dial", year: "Year of production", size: "Case size",
    material: "Case material", band: "Strap or bracelet", movement: "Movement", condition: "Condition",
    new: "new", used: "pre-owned", refurbished: "refurbished" },
  cs: { i: 2, watch: "Hodinky", dial: "Ciferník", year: "Rok výroby", size: "Rozměry pouzdra",
    material: "Materiál pouzdra", band: "Materiál řemínku nebo náramku", movement: "Strojek", condition: "Stav",
    new: "nové", used: "použité", refurbished: "repasované" },
  fr: { i: 3, watch: "Montre", dial: "Cadran", year: "Année de fabrication", size: "Dimensions du boîtier",
    material: "Matériau du boîtier", band: "Bracelet", movement: "Mouvement", condition: "État",
    new: "neuf", used: "occasion", refurbished: "reconditionné" },
  es: { i: 4, watch: "Reloj", dial: "Esfera", year: "Año de fabricación", size: "Tamaño de la caja",
    material: "Material de la caja", band: "Material de la correa o el brazalete", movement: "Movimiento", condition: "Estado",
    new: "nuevo", used: "de segunda mano", refurbished: "reacondicionado" },
};

const words = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "")
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const modelNames = families.map(name => ({ name, key: " " + words(name) + " " }));

function identityPart(value: unknown) {
  if (typeof value !== "string") return "";
  const part = value.trim().replace(/\s+/gu, " ");
  return part.length <= 100 && /^[\p{L}\p{N}][\p{L}\p{N}’' &/._+~()–-]*$/u.test(part) &&
    !/^(?:n\/?a|none|null|unknown|unbekannt|nicht angegeben|keine angabe|tbd)$/i.test(part) ? part : "";
}

function watchName(offer: WatchOffer, structuredBrand?: string | null) {
  const { product, text } = offer;
  const brand = identityPart(structuredBrand || product.brand);
  const reference = identityPart(product.reference_number);
  const attributes = product.attributes || {};
  // Only output known model names. A headline or an imported "Model" field
  // may actually contain a paragraph, price or seller contact information.
  let model = "";
  for (const field of [attributes.Model, attributes.Collection, text.name, product.name]) {
    if (typeof field !== "string" || !field.trim()) continue;
    const source = " " + words(field) + " ";
    model = modelNames.find(entry => source.includes(entry.key))?.name || "";
    if (model) break;
  }
  if (!brand || (!model && !reference)) return "";
  const parts = [brand];
  if (model && !words(brand).includes(words(model))) {
    if (words(model).startsWith(words(brand) + " ")) parts.length = 0;
    parts.push(model);
  }
  if (reference && !(" " + words(parts.join(" ")) + " ").includes(" " + words(reference) + " ")) {
    parts.push(reference);
  }
  return parts.join(" ");
}

/** Localize an already authorized XML offer. IDs, canonical slug, price,
 * eligibility, structured-copy provenance and Merchant enums stay intact. */
export function localizeKarivXmlOffer<T extends WatchOffer>(offer: T, locale: string, brand?: string | null): T | null {
  if (locale === "de") return offer;
  if (!Object.hasOwn(editions, locale)) return null;
  const copy = editions[locale as keyof typeof editions];
  const { product, apparel } = offer;
  const name = watchName(offer, brand);
  const color = dialLabel(apparel.color || "", copy.i);
  if (!name || !color || color.length > 100 || color.split("/").some(part => part.length > 40)) return null;
  const material = materialLabel(apparel.material || "", copy.i);
  const attr = (key: string) => String(product.attributes?.[key] ?? "").trim();
  const year = attr("Year of Production").match(/^(?:1[5-9]|20)\d{2}$/u)?.[0] || "";
  const diameter = attr("Case Diameter");
  const size = /^\d+(?:[.,]\d+)?(?:\s*[x×]\s*\d+(?:[.,]\d+)?)?\s*mm$/iu.test(diameter)
    ? diameter.replace(/(\d)[.,](?=\d)/g, locale === "en" ? "$1." : "$1,").replace(/\s*x\s*/i, " × ") : "";
  const subject = locale === "en" ? name + " " + copy.watch : copy.watch + " " + name;
  if (Array.from(subject).length > 150) return null;
  const title = [subject, size, year].filter(Boolean).join(" · ");
  const specs = [
    [copy.year, year],
    [copy.size, size], [copy.material, material], [copy.dial, color],
    [copy.movement, movementLabel(attr("Movement Type"), copy.i)],
    [copy.band, materialLabel(attr("Bracelet Material"), copy.i)],
    [copy.condition, copy[product.condition]],
  ];
  const separator = locale === "fr" ? " : " : ": ";
  const description = [subject + ".", ...specs.filter(([, value]) => value)
    .map(([label, value]) => label + separator + value + ".")].join(" ");
  return {
    ...offer, apparel: { ...apparel, color, material },
    text: { ...offer.text, name: Array.from(title).length <= 150 ? title : subject, description, short_description: null },
  };
}

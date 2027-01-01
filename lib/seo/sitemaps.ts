import "server-only";
import { SaxesParser } from "saxes";

const files = ["pages", "products", "content"] as const;
const languages = ["de", "en", "cs", "fr", "es"] as const;
const base = "https://24kariv.com";

function page(url: string) {
  const parsed = new URL(url);
  if (parsed.origin !== base || parsed.href !== url || parsed.search || parsed.hash || parsed.username || parsed.password)
    throw new Error("Unexpected sitemap address.");
  const [, first] = parsed.pathname.split("/");
  const locale = languages.find(l => l !== "de" && l === first) ?? "de";
  const path = (locale === "de" ? parsed.pathname : parsed.pathname.slice(3)) || "/";
  return { locale, path };
}

export function parseSitemap(xml: string) {
  const locs = new Set<string>();
  let loc = "";
  const elements: string[] = [];
  const parser = new SaxesParser();
  parser.on("doctype", () => { throw new Error("Unexpected DTD."); });
  parser.on("opentag", tag => {
    elements.push(tag.name);
    if (tag.name === "loc") loc = "";
  });
  const append = (text: string) => { if (elements.at(-1) === "loc") loc += text; };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => {
    if (elements.join("/") === "urlset/url/loc") {
      page(loc.trim());
      locs.add(loc.trim());
    }
    elements.pop();
  });
  parser.write(xml).close();
  if (!locs.size) throw new Error("No pages found.");
  return locs;
}

async function read(name: typeof files[number]) {
  const url = base + "/sitemap-" + name + ".xml";
  const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(9000) });
  if (!response.ok || !response.body) throw new Error("Sitemap unavailable.");
  const reader = response.body.getReader();
  const text = new TextDecoder();
  let xml = "", size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 12_000_000) {
      await reader.cancel();
      throw new Error("Sitemap too large.");
    }
    xml += text.decode(value, { stream: true });
  }
  return parseSitemap(xml + text.decode());
}

async function inventory() {
  const maps = await Promise.all(files.map(name => read(name).catch(() => null)));
  const paths = new Map<string, Set<string>>();
  const counts = languages.map(locale => ({ locale, totals: maps.map<number | null>(m => m ? 0 : null) }));
  maps.forEach((urls, index) => urls?.forEach(url => {
    const { locale, path } = page(url);
    const row = counts.find(c => c.locale === locale)!;
    row.totals[index] = (row.totals[index] ?? 0) + 1;
    if (!paths.has(path)) paths.set(path, new Set());
    paths.get(path)!.add(locale);
  }));
  const products = [...paths].filter(([path, locales]) =>
    /^\/product\/[a-z0-9._%~-]+$/i.test(path) && locales.size === languages.length
  ).map(([path]) => path).sort();
  return { counts, products, checked: new Date().toISOString() };
}

let snapshot: { until: number; data: ReturnType<typeof inventory> } | undefined;
export function sitemapInventory() {
  if (!snapshot || snapshot.until < Date.now()) {
    snapshot = { until: Date.now() + 900_000, data: inventory() };
    snapshot.data.then(data => {
      if (data.counts.some(c => c.totals.includes(null))) snapshot = undefined;
    }, () => { snapshot = undefined; });
  }
  return snapshot.data;
}

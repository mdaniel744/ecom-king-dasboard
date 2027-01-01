import "server-only";
import { googleRequest } from "./google";

const SITES = "https://www.googleapis.com/webmasters/v3/sites";
const INSPECT = "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect";
const ROOT = "https://24kariv.com/";
const PROPERTIES = ["sc-domain:24kariv.com", ROOT];
const PAGE_SIZE = 25_000;

// Search Console uses ISO 3166-1 alpha-3. Analytics and checkout use alpha-2.
// Keep all 249 entries here to avoid loading a country package on the server.
const COUNTRIES: Record<string, string> = {
  ABW: "AW", AFG: "AF", AGO: "AO", AIA: "AI", ALA: "AX", ALB: "AL", AND: "AD", ARE: "AE", ARG: "AR", ARM: "AM",
  ASM: "AS", ATA: "AQ", ATF: "TF", ATG: "AG", AUS: "AU", AUT: "AT", AZE: "AZ", BDI: "BI", BEL: "BE", BEN: "BJ",
  BES: "BQ", BFA: "BF", BGD: "BD", BGR: "BG", BHR: "BH", BHS: "BS", BIH: "BA", BLM: "BL", BLR: "BY", BLZ: "BZ",
  BMU: "BM", BOL: "BO", BRA: "BR", BRB: "BB", BRN: "BN", BTN: "BT", BVT: "BV", BWA: "BW", CAF: "CF", CAN: "CA",
  CCK: "CC", CHE: "CH", CHL: "CL", CHN: "CN", CIV: "CI", CMR: "CM", COD: "CD", COG: "CG", COK: "CK", COL: "CO",
  COM: "KM", CPV: "CV", CRI: "CR", CUB: "CU", CUW: "CW", CXR: "CX", CYM: "KY", CYP: "CY", CZE: "CZ", DEU: "DE",
  DJI: "DJ", DMA: "DM", DNK: "DK", DOM: "DO", DZA: "DZ", ECU: "EC", EGY: "EG", ERI: "ER", ESH: "EH", ESP: "ES",
  EST: "EE", ETH: "ET", FIN: "FI", FJI: "FJ", FLK: "FK", FRA: "FR", FRO: "FO", FSM: "FM", GAB: "GA", GBR: "GB",
  GEO: "GE", GGY: "GG", GHA: "GH", GIB: "GI", GIN: "GN", GLP: "GP", GMB: "GM", GNB: "GW", GNQ: "GQ", GRC: "GR",
  GRD: "GD", GRL: "GL", GTM: "GT", GUF: "GF", GUM: "GU", GUY: "GY", HKG: "HK", HMD: "HM", HND: "HN", HRV: "HR",
  HTI: "HT", HUN: "HU", IDN: "ID", IMN: "IM", IND: "IN", IOT: "IO", IRL: "IE", IRN: "IR", IRQ: "IQ", ISL: "IS",
  ISR: "IL", ITA: "IT", JAM: "JM", JEY: "JE", JOR: "JO", JPN: "JP", KAZ: "KZ", KEN: "KE", KGZ: "KG", KHM: "KH",
  KIR: "KI", KNA: "KN", KOR: "KR", KWT: "KW", LAO: "LA", LBN: "LB", LBR: "LR", LBY: "LY", LCA: "LC", LIE: "LI",
  LKA: "LK", LSO: "LS", LTU: "LT", LUX: "LU", LVA: "LV", MAC: "MO", MAF: "MF", MAR: "MA", MCO: "MC", MDA: "MD",
  MDG: "MG", MDV: "MV", MEX: "MX", MHL: "MH", MKD: "MK", MLI: "ML", MLT: "MT", MMR: "MM", MNE: "ME", MNG: "MN",
  MNP: "MP", MOZ: "MZ", MRT: "MR", MSR: "MS", MTQ: "MQ", MUS: "MU", MWI: "MW", MYS: "MY", MYT: "YT", NAM: "NA",
  NCL: "NC", NER: "NE", NFK: "NF", NGA: "NG", NIC: "NI", NIU: "NU", NLD: "NL", NOR: "NO", NPL: "NP", NRU: "NR",
  NZL: "NZ", OMN: "OM", PAK: "PK", PAN: "PA", PCN: "PN", PER: "PE", PHL: "PH", PLW: "PW", PNG: "PG", POL: "PL",
  PRI: "PR", PRK: "KP", PRT: "PT", PRY: "PY", PSE: "PS", PYF: "PF", QAT: "QA", REU: "RE", ROU: "RO", RUS: "RU",
  RWA: "RW", SAU: "SA", SDN: "SD", SEN: "SN", SGP: "SG", SGS: "GS", SHN: "SH", SJM: "SJ", SLB: "SB", SLE: "SL",
  SLV: "SV", SMR: "SM", SOM: "SO", SPM: "PM", SRB: "RS", SSD: "SS", STP: "ST", SUR: "SR", SVK: "SK", SVN: "SI",
  SWE: "SE", SWZ: "SZ", SXM: "SX", SYC: "SC", SYR: "SY", TCA: "TC", TCD: "TD", TGO: "TG", THA: "TH", TJK: "TJ",
  TKL: "TK", TKM: "TM", TLS: "TL", TON: "TO", TTO: "TT", TUN: "TN", TUR: "TR", TUV: "TV", TWN: "TW", TZA: "TZ",
  UGA: "UG", UKR: "UA", UMI: "UM", URY: "UY", USA: "US", UZB: "UZ", VAT: "VA", VCT: "VC", VEN: "VE", VGB: "VG",
  VIR: "VI", VNM: "VN", VUT: "VU", WLF: "WF", WSM: "WS", YEM: "YE", ZAF: "ZA", ZMB: "ZM", ZWE: "ZW",
};

type Site = { siteUrl: string; permissionLevel: string };
type GoogleRow = { keys: string[]; clicks: number; impressions: number; position: number };
type Sitemap = {
  path: string;
  contents?: { type: string; submitted?: string | number }[];
  lastDownloaded?: string;
  errors?: string | number;
  warnings?: string | number;
  isPending?: boolean;
};
type Inspection = {
  inspectionResult?: {
    indexStatusResult?: {
      verdict?: string;
      coverageState?: string;
      lastCrawlTime?: string;
      googleCanonical?: string;
    };
  };
};

export async function findProperty() {
  const { siteEntry = [] } = await googleRequest<{ siteEntry?: Site[] }>("search", SITES);
  const property = PROPERTIES.find((url) => siteEntry.some((site) =>
    site.siteUrl === url && ["siteOwner", "siteFullUser", "siteRestrictedUser"].includes(site.permissionLevel)
  ));
  if (!property) {
    throw Object.assign(new Error("No access to 24kariv.com in Search Console."), { status: 403 });
  }
  return property;
}

async function traffic(site: string, start: string, end: string) {
  const rows = [];
  // Group at property level. Adding query/page dimensions would drop anonymized traffic.
  for (let startRow = 0; ; startRow += PAGE_SIZE) {
    const { rows: page = [] } = await googleRequest<{ rows?: GoogleRow[] }>(
      "search", site + "/searchAnalytics/query",
      { startDate: start, endDate: end, type: "web", dataState: "final",
        dimensions: ["date", "country"], aggregationType: "byProperty", rowLimit: PAGE_SIZE, startRow }
    );
    for (const { keys, clicks, impressions, position } of page) {
      const [date, region] = keys;
      if (!date || date < start || date > end ||
          ![clicks, impressions, position].every(Number.isFinite)) {
        throw new Error("Invalid Search Console performance data.");
      }
      rows.push({ date, country: COUNTRIES[region?.toUpperCase()] ?? "ZZ", clicks, impressions, position });
    }
    if (page.length < PAGE_SIZE) return rows;
  }
}

function karivUrl(value: string) {
  if (typeof value !== "string" || !value.startsWith(ROOT) || value.includes("#") || value.includes("?")) return false;
  try {
    const url = new URL(value);
    return url.href === value && url.origin === "https://24kariv.com";
  } catch {
    return false;
  }
}

async function sitemapSummary(site: string) {
  const { sitemap = [] } = await googleRequest<{ sitemap?: Sitemap[] }>("search", site + "/sitemaps");
  return sitemap.filter((item) => karivUrl(item.path)).map((item) => {
    // Only submitted web URLs are counted. Google's deprecated indexed field is unreliable.
    const web = item.contents?.find((part) => part.type === "web")?.submitted;
    return {
      url: item.path,
      submitted: web == null ? null : Number(web),
      readAt: item.lastDownloaded ?? null,
      errors: Number(item.errors ?? 0),
      warnings: Number(item.warnings ?? 0),
      pending: item.isPending === true,
    };
  });
}

export async function loadSearch(start: string, end: string) {
  const property = await findProperty();
  const site = SITES + "/" + encodeURIComponent(property);
  const [rows, sitemaps] = await Promise.all([
    traffic(site, start, end),
    sitemapSummary(site).catch(() => null),
  ]);
  return { property, rows, sitemaps: sitemaps ?? [], sitemapError: sitemaps === null };
}

export async function inspectPages(property: string, urls: string[]) {
  if (!PROPERTIES.includes(property) || !Array.isArray(urls) || urls.length > 10 ||
      !urls.every(karivUrl) || new Set(urls).size !== urls.length) {
    throw new Error("Choose up to 10 distinct pages on 24kariv.com.");
  }
  return Promise.all(urls.map(async (url) => {
    try {
      const result = await googleRequest<Inspection>("search", INSPECT, {
        siteUrl: property, inspectionUrl: url, languageCode: "en-US",
      });
      const status = result.inspectionResult?.indexStatusResult;
      if (!status) throw new Error("Missing inspection result.");
      return {
        url,
        verdict: status.verdict ?? "VERDICT_UNSPECIFIED",
        coverage: status.coverageState ?? "No coverage information",
        crawledAt: status.lastCrawlTime ?? null,
        canonical: status.googleCanonical ?? null,
      };
    } catch (error) {
      const status = (error as {status?: number} | null)?.status;
      const coverage = status === 429 ? "Google inspection quota reached"
        : status === 403 ? "Google denied inspection access" : "Inspection unavailable";
      return { url, verdict: "ERROR", coverage, crawledAt: null, canonical: null };
    }
  }));
}

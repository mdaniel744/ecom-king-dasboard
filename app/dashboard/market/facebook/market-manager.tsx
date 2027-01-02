"use client";

import { useState, useRef } from "react";
import { BadgeCheck, ChevronDown, Copy, Download, ExternalLink, RefreshCw } from "lucide-react";
import { choices, languageNames, marketNames, markets, metaBusiness, metaSources, metaUrl,
  type Locale, type Market, type MarketConfig } from "@/lib/kariv-meta-markets";
import { saveMetaMarket } from "./actions";

const flags = {
  DE: <><path fill="#111" d="M0 0h30v6H0z"/><path fill="#de0020" d="M0 6h30v6H0z"/><path fill="#ffce00" d="M0 12h30v6H0z"/></>,
  FR: <><path fill="#002654" d="M0 0h10v18H0z"/><path fill="#ed2939" d="M20 0h10v18H20z"/></>,
  CZ: <><path fill="#d7141a" d="M0 9h30v9H0z"/><path fill="#11457e" d="M0 0l15 9L0 18z"/></>,
  ES: <><path fill="#aa151b" d="M0 0h30v18H0z"/><path fill="#f1bf00" d="M0 4h30v10H0z"/><path fill="#aa151b" d="M7 7h4v3q-2 4-4 0z"/></>,
  AT: <path fill="#ed2939" d="M0 0h30v6H0zM0 12h30v6H0z"/>,
  CH: <><path fill="#e11" d="M0 0h30v18H0z"/><path fill="white" d="M13 3h4v4h4v4h-4v4h-4v-4H9V7h4z"/></>,
};
const control = "min-h-10 rounded-lg border border-border bg-background px-3 text-sm text-foreground disabled:opacity-70";
const button = "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border bg-background px-3 text-sm font-medium hover:bg-muted disabled:opacity-50";

function Feed({ label, url }: { label: string; url: string }) {
  const [result, setResult] = useState("");
  const field = useRef<HTMLInputElement>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setResult("Copied");
    } catch {
      field.current?.focus();
      field.current?.select();
      setResult("Select and copy");
    }
  }
  return <div className="grid min-w-0 grid-cols-[1fr_auto] items-center gap-2 @min-[42rem]:grid-cols-[10rem_minmax(0,1fr)_auto_auto]">
    <span className="text-sm font-medium">{label}</span>
    <input readOnly aria-label={label + " feed URL"} value={url} ref={field} onFocus={event => event.target.select()}
      className={control + " col-start-1 row-start-2 w-full min-w-0 font-mono text-xs @min-[42rem]:col-start-2 @min-[42rem]:row-start-1"} />
    <button type="button" className={button + " col-start-2 row-start-2 @min-[42rem]:col-start-3 @min-[42rem]:row-start-1"} onClick={copy} aria-label={"Copy " + label + " URL"}>
      <Copy size={14} aria-hidden/><span aria-live="polite">{result || "Copy URL"}</span>
    </button>
    <a href={url} className="inline-flex min-h-10 items-center justify-end gap-1.5 text-sm text-primary hover:underline"
      aria-label={"Download " + label + " feed"}><Download size={15} aria-hidden/>CSV</a>
  </div>;
}

type Props = { storeId: string; initial: Record<Market,MarketConfig>; canEdit: boolean; counts: Record<string,number> };
function MarketEditor({ code, storeId, initial, canEdit, onSave }: Omit<Props,"counts"|"initial"> &
    { code: Market; initial: MarketConfig; onSave: (value: MarketConfig) => void }) {
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [checks, setChecks] = useState("");
  const eur = draft.currency === "EUR";
  const primary = initial.locale === "cs";
  const countryUrl = metaUrl(storeId, "country", code);
  const languageUrl = primary
    ? "https://mycontainergmbh.com/api/feeds/" + storeId + "/meta.xml?market=DE&locale=cs"
    : metaUrl(storeId, "language", initial.locale);
  const dirty = (Object.keys(initial) as (keyof MarketConfig)[]).some(key => draft[key] !== initial[key]);
  function change(update: Partial<MarketConfig>) {
    setDraft({ ...draft, ...update });
    setMessage("");
  }
  async function save() {
    setBusy(true);
    setMessage("");
    try {
      const response = await saveMetaMarket(code, draft);
      if (response.saved) {
        onSave(response.saved);
        setDraft(response.saved);
        setChecks("");
        setMessage("Saved. Connected feeds use these settings on the next fetch.");
      } else setMessage(response.error || "Please refresh and try again.");
    } catch { setMessage("Save failed. Reload to confirm your settings."); }
    finally { setBusy(false); }
  }
  async function check() {
    setBusy(true);
    setChecks("Checking ECOM feeds…");
    try {
      const reports = await Promise.all([countryUrl,languageUrl].map(async (url, index) => {
        const response = await fetch(url.slice(new URL(url).origin.length), { cache: "no-store" });
        if (!response.ok || response.headers.get("Content-Language") !== initial.locale)
          throw new Error("Unexpected feed language");
        if (index && primary) {
          const xml = new DOMParser().parseFromString(await response.text(), "application/xml");
          if (xml.querySelector("parsererror") || xml.querySelector("channel > language")?.textContent !== "cs")
            throw new Error("Primary feed mismatch");
          return "Czech primary XML · " + xml.querySelectorAll("channel > item").length + " watches";
        }
        const rows = response.headers.get("X-Feed-Items");
        const missing = response.headers.get("X-Feed-Missing");
        const state = response.headers.get("X-Feed-State");
        const csv = await response.text();
        const columns = index ? "id,override,title,description" : "id,override,price,sale_price,availability,link";
        if (!/^\d+$/.test(rows ?? "") || !/^\d+$/.test(missing ?? "") || !csv.startsWith(columns + "\r\n") ||
            csv.trimEnd().split("\n").length !== Number(rows) + 1 ||
            state !== (index ? "translation" : initial.enabled ? "enabled" : "held"))
          throw new Error("Feed mismatch");
        const label = index ? languageNames[initial.locale] : marketNames[code];
        return label + " · " + rows + " rows · " + missing + " missing translations";
      }));
      setChecks(reports.join(" / "));
    } catch { setChecks("Feed check failed. Refresh settings and check both files before connecting."); }
    finally { setBusy(false); }
  }
  return <div id={"market-" + code} className="space-y-4 border-t bg-muted/30 px-4 py-4 sm:px-5">
    <div className="grid gap-3 @min-[38rem]:grid-cols-3">
      <label className="grid gap-1 text-xs font-medium">Product page language
        <select className={control} value={draft.locale} disabled={busy || !canEdit}
          onChange={e => change({ locale: e.target.value as Locale })}>
          {choices[code].map(lang => <option key={lang} value={lang}>{languageNames[lang]}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-xs font-medium">Feed currency
        <select className={control} disabled={busy || !canEdit || draft.enabled || !["CH","CZ"].includes(code)}
          value={draft.currency} onChange={e => change({ currency: e.target.value as MarketConfig["currency"] })}>
          <option>EUR</option>
          {code === "CH" && <option value="CHF">CHF · draft only</option>}
          {code === "CZ" && <option value="CZK">CZK · draft only</option>}
        </select>
      </label>
      <label className="grid gap-1 text-xs font-medium">Country feed availability
        <select className={control} value={draft.enabled ? "on" : "off"} disabled={busy || !eur || !canEdit}
          onChange={e => change({ enabled: e.target.value === "on" })}>
          <option value="off">Paused</option>
          <option value="on">Use live stock</option>
        </select>
      </label>
    </div>
    <p className="text-sm leading-5 text-muted-foreground">
      Free insured delivery. Allow 1–3 business days for handling and {code === "DE" ? "1–3" : "3–7"} business days in transit.
      {code === "CH" && " Swiss checkout is in EUR. The dealer covers all import charges. Customs clearance may take extra time."}
      {code === "FR" && " Delivery covers metropolitan France only."}
      {code === "ES" && " Delivery excludes the Canary Islands, Ceuta and Melilla."}
      {code === "CZ" && " The Czech XML remains the primary inventory for all markets."}
      {!eur && <strong className="block pt-1 text-foreground">Select EUR to use live stock. {draft.currency} is saved for planning only.</strong>}
    </p>
    <div className="space-y-2 border-y py-3">
      <Feed label={marketNames[code] + " · Country"} url={countryUrl}/>
      {!primary && <Feed key={initial.locale} label={languageNames[initial.locale] + " · Language"} url={languageUrl}/>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy || dirty} onClick={check} className={button}><RefreshCw size={14} aria-hidden/>Check feeds</button>
        <span className="text-xs text-muted-foreground" role="status">{dirty ? "Save your changes to refresh the feed links." : checks}</span>
      </div>
    </div>
    <div className="flex flex-wrap items-end gap-3">
      <label className="grid min-w-0 gap-1 text-xs font-medium">Meta country source ID (optional)
        <input className={control + " w-full"} disabled={!canEdit || busy} inputMode="numeric" maxLength={24}
          placeholder="Link import diagnostics" value={draft.source} onChange={e => change({ source: e.target.value.trim() })}/>
      </label>
      {canEdit && <button type="button" disabled={!dirty || busy} onClick={save}
        className="inline-flex min-h-10 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50">
        Save settings
      </button>}
      <a className="inline-flex min-h-10 items-center gap-1.5 text-sm text-primary hover:underline" target="_blank" rel="noopener noreferrer"
        href={metaSources + (initial.source ? initial.source + "/" : "") + metaBusiness}>
        {initial.source ? "Country import report" : "Meta data sources"} <ExternalLink size={14} aria-hidden/>
      </a>
      {(primary || initial.locale === "de") && <a className="inline-flex min-h-10 items-center gap-1.5 text-sm text-primary hover:underline" target="_blank" rel="noopener noreferrer"
        href={metaSources + (primary ? "2599781193846449/" : "1938986267091130/") + metaBusiness}>
        {primary ? "Czech primary report" : "German language report"} <ExternalLink size={14} aria-hidden/></a>}
    </div>
    {message && <p className="text-sm font-medium" role="status">{message}</p>}
  </div>;
}

export function MarketManager({storeId, initial, canEdit, counts}: Props) {
  const [settings, setSettings] = useState(initial);
  const [open, setOpen] = useState<Market | null>(null);
  return <section className="@container overflow-hidden rounded-xl border bg-card shadow-sm">
    <div className="space-y-1 px-4 py-4 sm:px-5">
      <h2 className="font-semibold">Market management</h2>
      <p className="text-sm text-muted-foreground">Country files use EUR checkout prices and local links. Pausing a connected country marks its watches out of stock on Meta’s next import. Language files are shared across markets.</p>
      {!canEdit && <p className="text-xs text-muted-foreground">Only the store owner can edit these settings.</p>}
    </div>
    <div className="hidden grid-cols-[1.25fr_1fr_0.8fr_1fr_1fr_1.25rem] items-center gap-3 border-t bg-muted/50 px-5 py-2.5 text-xs font-medium text-muted-foreground @min-[44rem]:grid">
      <span>Market</span><span>Page language</span><span>Pricing</span><span>Matched IDs</span><span>ECOM status</span>
    </div>
    {markets.map(code => {
      const config = settings[code];
      const expanded = open === code;
      const count = counts[config.locale];
      const currency = config.currency === "EUR" ? "EUR" : config.currency + " plan";
      return <div key={code} className="border-t">
        <button className="grid w-full grid-cols-[minmax(0,1fr)_auto_1.25rem] items-center gap-x-3 gap-y-1 px-4 py-4 text-left text-sm hover:bg-muted/30 sm:px-5 @min-[44rem]:grid-cols-[1.25fr_1fr_0.8fr_1fr_1fr_1.25rem]"
          type="button" aria-expanded={expanded} aria-controls={"market-" + code} onClick={() => setOpen(expanded ? null : code)}>
          <span className="flex items-center gap-2 font-semibold"><svg viewBox="0 0 30 18" width="24" height="15" className="shrink-0 overflow-hidden rounded-[2px] bg-white ring-1 ring-black/10" aria-hidden>{flags[code]}</svg>{marketNames[code]}</span>
          <span className="col-span-3 row-start-2 pl-8 text-xs text-muted-foreground @min-[44rem]:col-auto @min-[44rem]:row-auto @min-[44rem]:pl-0 @min-[44rem]:text-sm">
            {languageNames[config.locale]}<span className="@min-[44rem]:hidden"> · {currency} · {count ?? "—"} matched</span>
          </span>
          <span className="hidden @min-[44rem]:block">{currency}</span>
          <span className="hidden tabular-nums @min-[44rem]:block">{count === undefined ? "Unavailable" : count + " / " + counts.cs}</span>
          <span className={config.enabled ? "inline-flex w-fit items-center gap-1 rounded-full bg-emerald-600/10 px-2 py-1 text-xs font-medium text-emerald-800" : "w-fit rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground"}>
            {config.enabled ? <><BadgeCheck size={14} aria-hidden/>Live stock</> : config.currency === "EUR" ? "Paused" : "Draft"}
          </span>
          <ChevronDown size={17} aria-hidden className={expanded ? "rotate-180" : ""}/>
        </button>
        <div hidden={!expanded}>
          <MarketEditor code={code} storeId={storeId} initial={config} canEdit={canEdit}
            onSave={value => setSettings(old => ({...old, [code]: value}))}/>
        </div>
      </div>;
    })}
    <p className="border-t px-4 py-3 text-xs leading-5 text-muted-foreground sm:px-5">ECOM checks each language against the primary watch IDs. Connect each CSV once under Country or language data. Confirm imports and ad eligibility in Commerce Manager.</p>
  </section>;
}

"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowDown, ArrowUp, ArrowUpDown, CheckCircle2, CircleAlert, Download,
  ExternalLink, Globe2, MousePointerClick, RefreshCw, ShoppingBag, Wallet, Eye,
} from "lucide-react";
import { summarize, countryName, shift, type Report, type Summary } from "@/lib/seo/report";
import { Indexing } from "./indexing";
import ui from "./seo.module.css";

const count = (n: number) => n.toLocaleString("en-US");
const pct = (n: number | null) => n == null ? "—" : (100 * n).toFixed(2) + "%";
const cash = (values: Record<string, number>) => Object.entries(values).map(([currency, cents]) =>
  (cents / 100).toLocaleString("en-GB", {style:"currency", currency, maximumFractionDigits:2})).join(" · ") || "€0.00";
const day = (s: string, year = false) => new Date(s).toLocaleDateString("en-GB", {
  timeZone: "UTC", day: "numeric", month: "short", year: year ? "numeric" : undefined,
});
const tabs = ["Performance", "Indexing", "Connections"] as const;
const graph = { clicks: "Google clicks", impressions: "Impressions", orders: "Orders placed", sessions: "Organic sessions" };
type Metric = keyof typeof graph;
type Geo = Summary["countries"][number];
type Sort = "name" | Metric | "position" | "ctr" | "paid" | "rate" | "purchases";

function Trend({ summary, metric, through }: { summary: Summary; metric: Metric; through: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const rows = summary.daily;
  const values = rows.map(r => r.date > through ? null : r[metric]);
  const max = Math.max(1, ...values.map(v => v ?? 0));
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const ceiling = Math.max(4, Math.ceil(max / step) * step);
  const x = (i: number) => (i / (rows.length - 1)) * 800;
  const y = (n: number) => 164 - 156 * n / ceiling;
  const points = values.flatMap((v,i) => v === null ? [] : [x(i) + "," + y(v)]);
  const index = hover ?? Math.max(0, points.length - 1);
  const active = values[index];
  const label = day(rows[index].date, true) + " · " + (active == null ? "Pending" : count(active));
  return <div className={ui.graph}>
    <div className={ui.ticks}>{[ceiling, ceiling / 2, 0].map(n => <span key={n}>{n.toLocaleString("en-US",{notation:"compact"})}</span>)}</div>
    <div className={ui.plot} tabIndex={0} role="slider" aria-label={graph[metric] + " by day"} aria-valuemin={1}
      aria-valuemax={rows.length} aria-valuenow={index+1} aria-valuetext={label}
      onPointerMove={e => {
        const box = e.currentTarget.getBoundingClientRect();
        setHover(Math.max(0, Math.min(rows.length-1, Math.round((e.clientX-box.left)/box.width*(rows.length-1)))));
      }}
      onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)}
      onKeyDown={e => {
        if (["ArrowLeft","ArrowRight","Home","End"].includes(e.key)) {
          e.preventDefault();
          setHover(e.key === "Home" ? 0 : e.key === "End" ? rows.length-1 :
            Math.max(0,Math.min(rows.length-1,index+(e.key === "ArrowLeft" ? -1 : 1))));
        }
      }}>
      <svg viewBox="0 0 800 170" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="seo-gradient" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity=".24"/><stop offset="100%" stopColor="currentColor" stopOpacity=".025"/>
        </linearGradient></defs>
        {[8,47,86,125,164].map(n => <path key={n} d={"M0 " + n + "H800"} stroke="var(--border)" strokeDasharray="4 4"/>)}
        {points.length > 0 && <>
          <polygon points={"0,164 " + points.join(" ") + " " + x(points.length-1) + ",164"} fill="url(#seo-gradient)" />
          <polyline points={points.join(" ")} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
        </>}
        {hover !== null && <path d={"M" + x(index) + " 8V164"} stroke="currentColor" opacity=".45" strokeDasharray="3 4"/>}
      </svg>
      {active != null && <span className={ui.point} style={{left:x(index)/8+"%",top:y(active)/1.7+"%"}} />}
      {hover !== null && <span className={ui.tip} style={{left:"clamp(76px," + x(index)/8 + "%,100% - 76px)"}}>{label}</span>}
      <div className={ui.labels}>{[0,.25,.5,.75,1].map(f => <span key={f}>{day(rows[Math.round(f*(rows.length-1))].date)}</span>)}</div>
    </div>
  </div>;
}

function CountryTable({ summary, data, onSelect }: { summary: Summary; data: Report; onSelect: (s:string) => void }) {
  const [sort, setSort] = useState<Sort>(data.search ? "clicks" : "orders");
  const [up, setUp] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const latest = data.search?.rows.reduce((d,r) => r.date > d ? r.date : d, "") ?? "";
  const search = latest >= summary.start, sales = !!data.orders;
  const ga = !!data.analytics?.some(r => r.date >= summary.start);
  const rows = [...summary.countries].sort((a,b) => {
    const x = a[sort], y = b[sort];
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    const d = typeof x === "string" ? x.localeCompare(String(y)) : x - Number(y);
    return d === 0 ? b.impressions - a.impressions : up ? d : -d;
  });
  const header = (key: Sort, title: string) => <th aria-sort={sort !== key ? "none" : up ? "ascending" : "descending"}>
    <button onClick={() => { setSort(key); setUp(sort === key ? !up : key === "name" || key === "position"); }}>
      {title}{sort !== key ? <ArrowUpDown /> : up ? <ArrowUp /> : <ArrowDown />}
    </button></th>;
  const cells = (row: Geo) => [
    search ? count(row.clicks) : "—", search ? count(row.impressions) : "—", pct(row.ctr),
    row.position?.toFixed(1) ?? "—", sales ? count(row.orders) : "—", sales ? count(row.paid) : "—",
    sales ? cash(row.money) : "—", ...(ga ? [count(row.sessions), count(row.purchases), pct(row.rate)] : []),
  ];
  const exportReport = () => {
    const fields = ["Start","End","Search data through","Country","Code","Google clicks","Impressions","CTR","Avg. position","Orders (all channels)","Paid orders","Gross order value",
      ...(ga ? ["Organic sessions","Organic purchases","Session purchase rate"] : [])];
    const csv = [fields,...rows.map(r => [summary.start, summary.end, search ? latest : "Unavailable", r.name,r.code,...cells(r)])]
      .map(row => row.map(v => '"' + v.replaceAll('"','""') + '"').join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\uFEFF",csv],{type:"text/csv;charset=utf-8"}));
    a.download = "24kariv-countries-" + summary.start + "-" + summary.end + ".csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return <section className={ui.panel}>
    <div className={ui.top}>
      <div><h2>Country breakdown</h2><p>Search location for traffic · Shipping destination for orders</p></div>
      <button className={ui.control} disabled={!rows.length} onClick={exportReport}><Download />Export CSV</button>
    </div>
    <div className={ui.scroll}><table>
      <thead><tr>{header("name","Country")}{header("clicks","Clicks")}{header("impressions","Impressions")}
        {header("ctr","CTR")}{header("position","Avg. position")}{header("orders","Orders")}{header("paid","Paid")}
        <th>Order value</th>{ga && <>{header("sessions","Sessions")}{header("purchases","Purchases")}{header("rate","Purchase rate")}</>}
      </tr></thead>
      <tbody>{rows.slice(0,expanded ? undefined : 10).map(row => <tr key={row.code}>
        <th><button onClick={() => onSelect(row.code)}><span className={ui.code}>{row.code}</span>{row.name}</button></th>
        {cells(row).map((value,i) => <td key={i}>{value}</td>)}
      </tr>)}</tbody>
    </table></div>
    {!rows.length && <p className={ui.blank}>{search || sales || ga ? "No activity reported for this selection." : "Connect a data source to see country results."}</p>}
    {rows.length > 10 && <button className={ui.more} onClick={() => setExpanded(!expanded)}>{expanded ? "Show fewer" : "Show all " + rows.length + " countries"}</button>}
    <p className={ui.foot}>Orders include all channels and exclude cancellations, tests and availability requests. Order value includes unpaid orders.
      {ga ? " Sessions, purchases and purchase rate reflect GA4 Organic Search only." : " Organic session and purchase attribution require GA4."}</p>
  </section>;
}

function Connections({ data }: { data: Report }) {
  return <section className={ui.panel}><div className={ui.top}><h2>Data sources</h2></div>
    {[
      { name: "Google Search Console", ok: !!data.search, text: data.search ?
        data.search.property + " · Finalized Google web search results, grouped by search country and Pacific date." :
        data.searchError || "Search Console data is unavailable." },
      { name: "Kariv orders", ok: !!data.orders, text: data.orders ? "Binding orders by placement date in Pacific time and delivery country. Paid status reflects the current order record." : "Order data is unavailable. Check ECOM access and the order schema." },
      { name: "Storefront sitemaps", ok: !!data.inventory && data.inventory.counts.every(c => !c.totals.includes(null)), text: "Pages, products and content are counted directly from 24kariv.com every 15 minutes when viewed. A dash means the file was unavailable." },
      { name: "Google Analytics 4", ok: !!data.analytics, text: data.analytics ?
        "Organic Search sessions by visitor country in the property time zone. Purchase rate is the share of sessions with a purchase. A dash indicates insufficient tracking data." :
        (data.analyticsError || "No GA4 property configured.") + " To measure organic conversions, set up consented session and purchase events, grant Viewer access, enable the Analytics Data API and set KARIV_GA4_PROPERTY_ID on the server." },
    ].map(item => <div className={ui.source} key={item.name}>
      {item.ok ? <CheckCircle2 className={ui.good}/> : <CircleAlert className={ui.attention} />}
      <div><h3>{item.name}</h3><p>{item.text}</p></div>
      <span>{item.ok ? "Connected" : "Needs setup"}</span>
    </div>)}
    <p className={ui.foot}>Search Console quota project · {data.searchQuotaProject || "Not configured"}</p>
    <p className={ui.foot}>Reporting account · {data.email || "Not configured"}</p>
  </section>;
}

export function SeoDashboard({ data }: { data: Report }) {
  const [tab, setTab] = useState<typeof tabs[number]>("Performance");
  const [country, setCountry] = useState("");
  const [days, setDays] = useState(28);
  const [metric, setMetric] = useState<Metric>(data.search ? "clicks" : "orders");
  const [busy, start] = useTransition();
  const router = useRouter();
  const end = data.yesterday;
  const countries = useMemo(() => {
    const codes = new Set(["DE","GB","CZ","FR","ES","AT","CH"]);
    for (const rows of [data.search?.rows,data.analytics,data.orders]) rows?.forEach(r => codes.add(r.country));
    return [...codes].map(code => ({code,name:countryName(code)})).sort((a,b) => a.name.localeCompare(b.name));
  }, [data]);
  const latest = useMemo(() => data.search?.rows.reduce((d,r) => r.date > d ? r.date : d, "") || "",[data]);
  const report = useMemo(() => summarize(data,end,days,country),[data,end,days,country]);
  const previous = useMemo(() => summarize(data,shift(end,-days),days,country),[data,end,days,country]);
  const stats = report.total;
  const traffic = !!data.search && latest >= report.start;
  const orders = !!data.orders;
  const sessions = !!data.analytics?.some(r => r.date >= report.start);
  const available = { clicks:traffic, impressions:traffic, orders, sessions };
  const selected = available[metric] ? metric : (Object.keys(graph) as Metric[]).find(m => available[m]);
  const delta = (k: Metric) => {
    if (!available[k]) return "Unavailable";
    if (k !== "orders" && k !== "sessions" && latest < end) return "Final through " + day(latest);
    const before = previous.total[k];
    if (!before) return "Previous period · 0";
    const diff = (stats[k] - before) / before * 100;
    return (diff > 0 ? "+" : "") + diff.toFixed(1) + "% vs prior " + days + " days";
  };
  const cards = [
    { icon: MousePointerClick, label: "Google clicks", value: traffic ? count(stats.clicks) : "—", note: delta("clicks") },
    { icon: Eye, label: "Impressions", value: traffic ? count(stats.impressions) : "—", note: "CTR " + pct(stats.ctr) + " · Position " + (stats.position?.toFixed(1) ?? "—") },
    { icon: ShoppingBag, label: "Orders placed", value: orders ? count(stats.orders) : "—", note: orders ? count(stats.paid) + " paid · All channels" : "Unavailable" },
    { icon: Wallet, label: "Gross order value", value: orders ? cash(stats.money) : "—", note: "By shipping destination" },
  ];
  const issues = [!data.search && "Search Console",!orders && "orders",(!data.inventory || data.inventory.counts.some(c => c.totals.includes(null))) && "sitemap counts",
    !!data.analyticsError && "GA4"].filter(Boolean);
  const results = data.home?.rows ?? [];
  const indexed = results.filter(r => r.verdict === "PASS").length;
  return <div className={ui.page}>
    <div className={ui.heading}>
      <div><h1>SEO dashboard</h1><p><Globe2 /> 24kariv.com <span>·</span> Updated {data.asOf.slice(11,16)} UTC</p></div>
      <button className={ui.control} onClick={() => start(() => router.refresh())} disabled={busy}>
        <RefreshCw className={busy ? "animate-spin" : ""} />{busy ? "Refreshing…" : "Refresh"}
      </button>
    </div>
    <nav aria-label="SEO reports" className={ui.tabs}>
      {tabs.map(t => <button key={t} aria-current={t === tab ? "page" : undefined} onClick={() => setTab(t)}>{t}</button>)}
    </nav>
    {tab !== "Connections" && !!issues.length && <div className={ui.note} role="status">
      <span>Unavailable · {issues.join(", ")}</span><button onClick={() => setTab("Connections")}>Review connections</button>
    </div>}
    {tab === "Performance" && <>
      <div className={ui.filters}>
        <div className={ui.tools}>
          <select aria-label="Country" value={country} onChange={e=>setCountry(e.target.value)}>
            <option value="">All countries</option>
            {countries.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
          <select aria-label="Period" value={days} onChange={e=>setDays(Number(e.target.value))}>
            {[7,28,90].map(d => <option value={d} key={d}>Last {d} days</option>)}
          </select>
        </div>
        <p>{day(report.start,true)} – {day(end,true)} · Pacific time</p>
      </div>
      <div className={ui.cards}>{cards.map(c => <div className={ui.card} key={c.label}>
        <div><c.icon />{c.label}</div><strong>{c.value}</strong><small>{c.note}</small>
      </div>)}</div>
      <section className={ui.panel}>
        <div className={ui.top}><div><h2>Daily performance</h2><p>{country ? countryName(country) : "All countries"}
          {selected && " · " + delta(selected)}</p></div>
          {selected && <select aria-label="Chart metric" value={selected} onChange={e => setMetric(e.target.value as Metric)}>
            {(Object.keys(graph) as Metric[]).filter(k => available[k]).map(k => <option key={k} value={k}>{graph[k]}</option>)}
          </select>}
        </div>
        {selected ? <Trend key={selected + days + country} summary={report} metric={selected}
          through={selected === "orders" || selected === "sessions" ? end : latest}/> :
          <p className={ui.blank}>No daily measurements available yet.</p>}
        <div className={ui.strip}>
          <div><small>Organic sessions</small><b>{sessions ? count(stats.sessions) : "—"}</b></div>
          <div><small>Organic purchases</small><b>{sessions ? count(stats.purchases) : "—"}</b></div>
          <div><small>Purchase rate</small><b>{pct(stats.rate)}</b></div>
          <button onClick={() => setTab("Connections")}>{sessions ? "GA4 details" : "Set up GA4"}</button>
        </div>
      </section>
      <CountryTable summary={report} data={data} onSelect={setCountry}/>
      <section className={ui.panel}><div className={ui.top}><div><h2>Indexing across five languages</h2>
        <p>{results.length && !results.some(r=>r.verdict === "ERROR" || r.verdict === "VERDICT_UNSPECIFIED") ?
          indexed + " of 5 homepages indexed" : "Review sitemaps and individual URL checks"} · Sitewide</p></div>
        <button className={ui.control} onClick={() => setTab("Indexing")}>View indexing <ExternalLink /></button>
      </div></section>
    </>}
    {tab === "Indexing" && <Indexing key={data.asOf} data={data}/>}
    {tab === "Connections" && <Connections data={data}/>}
  </div>;
}

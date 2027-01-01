"use client";
import { useState, useTransition } from "react";
import { CheckCircle2, ExternalLink, LoaderCircle, ScanSearch } from "lucide-react";
import { languages, urlsFor, type Report } from "@/lib/seo/report";
import { checkIndex } from "./actions";
import ui from "./seo.module.css";

const number = (n?: number | null) => n == null ? "—" : n.toLocaleString("en-US");
const date = (s: string | null) => s ? new Date(s).toLocaleDateString("en-GB", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
}) : "—";

export function Indexing({ data }: { data: Report }) {
  const [path, setPath] = useState("/");
  const [query, setQuery] = useState("");
  const [last, setLast] = useState(data.home);
  const [pending, start] = useTransition();
  const products = data.inventory?.products ?? [];
  const key = query.trim().replace(/^https:\/\/24kariv\.com(?:\/(?:cs|en|fr|es))?\/product\//, "").replace(/^\/?product\//, "");
  const target = path === "product" ? "/product/" + key : path;
  const valid = path !== "product" || products.includes(target);
  const matches = key && !valid ? products.filter(p => p.slice(9).includes(key.toLowerCase())).slice(0, 5) : [];
  const report = target === "/" && last?.rows[0]?.url !== urlsFor("/")[0] ? data.home :
    last?.rows[0]?.url === urlsFor(target)[0] ? last : null;
  const [error, setError] = useState(false);
  const pass = report?.rows.filter(r => r.verdict === "PASS").length;
  const known = report?.rows.filter(r => r.verdict !== "ERROR" && r.verdict !== "VERDICT_UNSPECIFIED").length;
  const check = () => start(async () => {
    setError(false);
    try {
      const result = await checkIndex(target);
      if (result) setLast(result);
      else setError(true);
    } catch { setError(true); }
  });
  const maps = data.search?.sitemaps;
  return <>
    <section className={ui.panel}>
      <div className={ui.top}>
        <div><h2>Google index status</h2>
          <p>Google indexes URLs. One page can appear in searches from many countries.</p></div>
        {report && !!known && <span className={ui.tag}>{pass} of {known} reported URLs indexed</span>}
      </div>
      <div className={ui.tools}>
        <select aria-label="Page to inspect" value={path} disabled={pending} onChange={e => { setPath(e.target.value); setError(false); }}>
          <option value="/">Homepage</option><option value="/shop">Watch catalogue</option>
          <option value="product" disabled={!products.length}>Product page</option>
        </select>
        {path === "product" && <input aria-label="Watch URL or slug" value={query} placeholder="Paste a watch URL or find a model"
          className={ui.grow} disabled={pending} onChange={e => {setQuery(e.target.value); setError(false);}} />}
        <button type="button" className={ui.primary} onClick={check} disabled={!valid || pending || !data.search}>
          {pending ? <LoaderCircle className="animate-spin" /> : <ScanSearch />}Check five URLs
        </button>
      </div>
      {!valid && <div className={ui.matches}>
        {matches.length ? matches.map(p => <button key={p} onClick={() => setQuery(p.slice(9))}>{p.slice(9)}</button>) :
          <p>Choose a watch listed in all five languages in the product sitemap.</p>}
      </div>}
      {!data.search ? <p className={ui.note}>Search Console access is needed for Google’s URL inspection results.</p> :
        error && <p className={ui.note} role="alert">Couldn’t check these URLs. Please try again later.</p>}
      <div className={ui.scroll}><table><thead><tr>
        <th>Language</th><th>Site pages</th><th>Products</th><th>Content</th><th>Selected URL in Google</th><th>Last crawl</th>
      </tr></thead><tbody>
        {Object.entries(languages).map(([code, name], i) => {
          const counts = data.inventory?.counts.find(row => row.locale === code)?.totals;
          const status = report?.rows[i];
          const url = urlsFor(target)[i];
          return <tr key={code}>
            <th>{valid ? <a href={url} target="_blank" rel="noreferrer">{name} <ExternalLink /></a> : name}</th>
            {[0,1,2].map(j => <td key={j}>{number(counts?.[j])}</td>)}
            <td className={ui.wrap}>
              {status ? <>
                <span className={status.verdict === "PASS" ? ui.good : ui.attention}>
                  {status.verdict === "PASS" && <CheckCircle2 />} {status.coverage}
                </span>
                {status.canonical && status.canonical !== url && <small>Google canonical · {status.canonical}</small>}
              </> : pending ? "Checking…" : "Not checked"}
            </td>
            <td>{date(status?.crawledAt ?? null)}</td>
          </tr>;
        })}
      </tbody></table></div>
      <p className={ui.foot}>The three counts come from the live XML sitemaps. Only the selected page is inspected in each language. {report && "Checked " + new Date(report.at).toISOString().slice(0, 16).replace("T"," ") + " UTC. "}Results are reused for one hour.</p>
    </section>
    <section className={ui.panel}>
      <div className={ui.top}><div><h2>Sitemaps</h2><p>Latest processing status from Search Console</p></div>
        <a href="https://24kariv.com/sitemap.xml" target="_blank" rel="noreferrer">Open sitemap <ExternalLink /></a></div>
      {data.search?.sitemapError || !maps ? <p className={ui.foot}>Google’s sitemap report is unavailable.</p> :
        !maps.length ? <p className={ui.foot}>No submitted sitemaps reported for this property.</p> :
        <div className={ui.scroll}><table><thead><tr><th>File</th><th>Submitted URLs</th><th>Last read</th><th>Warnings</th><th>Errors</th><th>State</th></tr></thead>
          <tbody>{maps.map(m => <tr key={m.url}>
            <th><a href={m.url} target="_blank" rel="noreferrer">{m.url.replace("https://24kariv.com/","")} <ExternalLink /></a></th>
            <td>{number(m.submitted)}</td><td>{date(m.readAt)}</td><td>{number(m.warnings)}</td><td>{number(m.errors)}</td>
            <td>{m.pending ? "Pending" : m.errors ? "Error" : m.warnings ? "Review" : m.readAt ? "Read" : "Awaiting read"}</td>
          </tr>)}</tbody></table></div>}
      <p className={ui.foot}>URL counts and inspection results show the latest available status, independent of the performance dates and country filter.</p>
    </section>
  </>;
}

"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import { KARIV_XML_LOCALES } from "@/lib/merchant-locales";

type Language = (typeof KARIV_XML_LOCALES)[number];
const languages = { de: "German", en: "English", cs: "Czech", fr: "French", es: "Spanish" };

// Inline artwork keeps the flag visible on systems without flag emoji fonts.
function FlagIcon({ locale }: { locale: Language }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      data-flag={locale}
      viewBox="0 0 60 36"
      preserveAspectRatio="none"
      width="24"
      height="16"
      className="shrink-0 overflow-hidden rounded-[2px] ring-1 ring-black/10 dark:ring-white/20"
    >
      {flags[locale]}
    </svg>
  );
}

const flags = {
  de: (
    <>
      <rect width="60" height="12" fill="#000" />
      <rect y="12" width="60" height="12" fill="#DD0000" />
      <rect y="24" width="60" height="12" fill="#FFCE00" />
    </>
  ),
  en: (
    <>
      <rect width="60" height="36" fill="#012169" />
      <path d="M0 0 60 36M60 0 0 36" stroke="#fff" strokeWidth="7.2" />
      <path d="M0 0 30 18H25.3L0 2.8ZM60 0 30 18V15.2L55.3 0ZM60 36 30 18H34.7L60 33.2ZM0 36 30 18V20.8L4.7 36Z" fill="#C8102E" />
      <path d="M30 0v36M0 18h60" stroke="#fff" strokeWidth="12" />
      <path d="M30 0v36M0 18h60" stroke="#C8102E" strokeWidth="7.2" />
    </>
  ),
  cs: (
    <>
      <rect width="60" height="18" fill="#fff" />
      <rect y="18" width="60" height="18" fill="#D7141A" />
      <path d="M0 0 30 18 0 36Z" fill="#11457E" />
    </>
  ),
  fr: (
    <>
      <rect width="20" height="36" fill="#002654" />
      <rect x="20" width="20" height="36" fill="#fff" />
      <rect x="40" width="20" height="36" fill="#ED2939" />
    </>
  ),
  es: (
    <>
      <rect width="60" height="36" fill="#AA151B" />
      <rect y="9" width="60" height="18" fill="#F1BF00" />
      <path d="M14 16v8m12-8v8" stroke="#fff" strokeWidth="2" />
      <path d="M16 16h8v5a4 4 0 0 1-8 0zM16 12l2 1 2-2 2 2 2-1-1 3h-6z" fill="#AA151B" />
      <path d="M20 16h4v4h-4zM16 20h4v4q-4 0-4-4" fill="#fff" />
      <circle cx="20" cy="20" r="1.6" fill="#003B80" />
    </>
  ),
};

type Destination = "google" | "meta";

function FeedRow({ storeId, locale, count, destination }: { storeId: string; locale: Language; count?: number; destination: Destination }) {
  const name = languages[locale];
  // Scheduled fetches must always point to production, even when copied in a preview.
  const url = `https://mycontainergmbh.com/api/feeds/${storeId}/${destination}.xml?market=DE&locale=${locale}`;
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");

  useEffect(() => {
    if (state !== "copied") return;
    const timer = window.setTimeout(() => setState("idle"), 2500);
    return () => window.clearTimeout(timer);
  }, [state]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setState("copied");
    } catch {
      input.current?.focus();
      input.current?.select();
      setState("manual");
    }
  }

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 px-3 py-3 sm:px-5 @min-[43rem]:grid-cols-[10rem_minmax(0,1fr)_auto_auto] @min-[43rem]:py-4">
      <div className="min-w-0 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <FlagIcon locale={locale} />
          <span className="font-semibold">{name}</span>
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground/80">{locale}</code>
        </div>
        <p className="mt-0.5 pl-8 text-xs tabular-nums text-foreground/75">
          {count === undefined ? "Count unavailable" : `${count} ${count === 1 ? "watch" : "watches"}`}
        </p>
      </div>
      <input
        ref={input}
        readOnly
        aria-label={`${name} XML feed URL`}
        value={url}
        onFocus={event => event.currentTarget.select()}
        onClick={event => event.currentTarget.select()}
        className="col-start-1 row-start-2 h-11 w-full min-w-0 rounded-lg border bg-muted/40 px-3 font-mono text-xs text-foreground/80 focus-visible:outline-2 focus-visible:outline-ring @min-[43rem]:col-start-2 @min-[43rem]:row-start-1"
      />
      <button
        type="button"
        onClick={copy}
        aria-label={`Copy URL for ${name} XML feed`}
        className="col-start-2 row-start-2 inline-flex h-11 min-w-25 items-center justify-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring @min-[43rem]:col-start-3 @min-[43rem]:row-start-1"
      >
        {state === "copied" ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
        {state === "copied" ? "Copied" : "Copy URL"}
      </button>
      <a
        href={url}
        aria-label={`Open XML for ${name} in a new tab`}
        target="_blank"
        rel="noopener noreferrer"
        className="col-start-2 row-start-1 inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-1 text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring @min-[43rem]:col-start-4"
      >
        Open XML <ExternalLink size={14} aria-hidden />
      </a>
      <span role="status" className={state === "manual" ? "col-span-full text-xs text-amber-900" : "sr-only"}>
        {state === "manual" ? "Use your device’s Copy command on the selected URL." : state === "copied" ? `${name} feed URL copied.` : ""}
      </span>
    </li>
  );
}

export function KarivXmlFeeds({ storeId, counts, destination = "google" }: {
  storeId: string; counts: Partial<Record<Language, number>>; destination?: Destination;
}) {
  const locales = destination === "meta" ? ["cs" as const, ...KARIV_XML_LOCALES.filter(code => code !== "cs")] : KARIV_XML_LOCALES;
  return (
    <ul className="@container divide-y" aria-label="XML product feeds by language">
      {locales.map(locale => <FeedRow key={locale} storeId={storeId} locale={locale} count={counts[locale]} destination={destination} />)}
    </ul>
  );
}

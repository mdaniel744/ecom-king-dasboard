"use server";

import { getCurrentStore } from "@/lib/get-current-store";
import { isLocalDemoMode } from "@/lib/local-demo";
import { isKarivMerchantStore } from "@/lib/merchant-locales";
import { findProperty, inspectPages } from "@/lib/seo/search";
import { sitemapInventory } from "@/lib/seo/sitemaps";
import { urlsFor, type Inspection } from "@/lib/seo/report";

// Bound calls to the inspection API independently of dashboard filters and reloads.
const recent = new Map<string, { expires: number; data: Promise<Inspection> }>();
const checks: number[] = [];

export async function checkIndex(path: string): Promise<Inspection | null> {
  const store = await getCurrentStore();
  if (isLocalDemoMode || !isKarivMerchantStore(store)) return null;
  if (typeof path !== "string" || path.length > 512) return null;
  try {
    if (path !== "/" && path !== "/shop" && !(await sitemapInventory()).products.includes(path)) return null;
    const now = Date.now();
    for (const [key, cached] of recent) if (now > cached.expires) recent.delete(key);
    const existing = recent.get(path);
    if (existing) return await existing.data;
    while (checks.length && checks[0] < now - 86_400_000) checks.shift();
    if (checks.length >= 300 || checks.filter(t => t > now - 60_000).length >= 10) return null;
    checks.push(now);
    const data = findProperty().then(async property => ({
      at: new Date().toISOString(), rows: await inspectPages(property, urlsFor(path)),
    }));
    recent.set(path, { expires: now + 3_600_000, data });
    const result = await data;
    if (result.rows.some(r => r.verdict === "ERROR")) recent.delete(path);
    return result;
  } catch {
    recent.delete(path);
    return null;
  }
}

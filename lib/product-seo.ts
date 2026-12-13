import { z } from "zod";
import type { Metadata } from "next";
import type { Store } from "./types";
import { KARIV_GLAMOUR_STORE_ID } from "./tenant-ids.js";
import { karivProductUrl } from "./kariv-product-url.ts";

export function productTags(raw: string) {
  const tags = new Map<string, string>();
  for (const item of raw.split(/[,\n]/)) {
    const tag = item.normalize("NFC").trim().replace(/\s+/g, " ");
    const key = tag.toLowerCase();
    if (key && !tags.has(key)) tags.set(key, tag);
  }
  return [...tags.values()];
}

function safeCanonicalPath(path: string) {
  if (!path) return true;
  try {
    const decoded = decodeURIComponent(path);
    return path.startsWith("/") && /^\/(?!\/)/.test(decoded) && !/[\\?#\p{Cc}]/u.test(decoded) &&
      !decoded.split("/").some(part => part === "." || part === "..");
  } catch { return false; }
}

const plain = (limit: number) => z.string().trim().max(limit).regex(/^[^<>]*$/, "Use plain text.").default("");
export const productSeoSchema = z.object({
  product_tags: z.union([z.string().max(4000), z.array(z.string())])
    .transform(input => productTags(Array.isArray(input) ? input.join(",") : input))
    .pipe(z.array(z.string().max(80, "Keep each tag within 80 characters.")
      .regex(/^[^<>\p{Cc}]+$/u, "Use plain text for product tags.")).max(30, "Use up to 30 product tags."))
    .default([]),
  focus_keyphrase: plain(120),
  canonical_path: plain(1000).refine(safeCanonicalPath, "Use a path on this store, e.g. /products/example, without a query or fragment."),
  search_visibility: z.enum(["default", "noindex"]).default("default"),
  social_title: plain(200),
  social_description: plain(500),
  social_image: z.string().trim().max(2000).default(""),
  locale: z.string().regex(/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i).or(z.literal("")).default(""),
}).strict();
export type ProductSeo = z.infer<typeof productSeoSchema>;
export type ProductSeoState = { settings: ProductSeo | null; error: string | null };

export function hasProductSeo(seo: ProductSeo) {
  return Boolean(seo.product_tags.length || seo.focus_keyphrase || seo.canonical_path ||
    seo.search_visibility !== "default" || seo.social_title || seo.social_description || seo.social_image);
}

export type SeoStore = Pick<Store, "id" | "domain" | "product_url_path" | "product_url_path_overrides" |
  "source_locale_has_prefix" | "google_content_language">;

// Never pass the full store (which can include mail credentials) to a client component.
export function seoStore(store: SeoStore): SeoStore {
  const { id, domain, product_url_path, product_url_path_overrides, source_locale_has_prefix, google_content_language } = store;
  return { id, domain, product_url_path, product_url_path_overrides, source_locale_has_prefix, google_content_language };
}

export function previewProductUrl(store: SeoStore, slug: string, locale: string) {
  if (store.id === KARIV_GLAMOUR_STORE_ID) return karivProductUrl({ id: "product-url", slug });
  const prefix = locale === store.google_content_language && !store.source_locale_has_prefix ? "" : locale;
  const path = store.product_url_path_overrides?.[locale] || (store.product_url_path ?? "products");
  const pathname = "/" + [prefix, path.replace(/^\/+|\/+$/g, ""), encodeURIComponent(slug || "product-url")].filter(Boolean).join("/");
  if (!store.domain) return pathname;
  try {
    const site = new URL(/^https?:\/\//i.test(store.domain) ? store.domain : "https://" + store.domain);
    return site.origin + site.pathname.replace(/\/$/, "") + pathname;
  } catch { return pathname; }
}

// Storefront adapter: use the resolved, localized page URL and text. Editorial
// notes and tags are deliberately not part of the public metadata.
export function productPageMetadata(page: {
  url: string; locale: string; title: string; description: string;
  images: { url: string; alt: string }[];
}, seo: ProductSeo): Metadata {
  const pageUrl = new URL(page.url);
  const useOverrides = !seo.locale || seo.locale.toLowerCase() === page.locale.toLowerCase();
  const canonical = useOverrides && seo.canonical_path && safeCanonicalPath(seo.canonical_path)
    ? new URL(seo.canonical_path, pageUrl.origin).href : pageUrl.href;
  const title = (useOverrides && seo.social_title) || page.title;
  const description = (useOverrides && seo.social_description) || page.description;
  const image = page.images.find(i => i.url === seo.social_image) ?? page.images[0];
  const images = [];
  if (image?.url) {
    const url = URL.parse(image.url, pageUrl.origin);
    if (url && ["https:", "http:"].includes(url.protocol)) images.push({ url: url.href, alt: image.alt });
  }
  return {
    title: { absolute: page.title }, description: page.description,
    alternates: { canonical },
    ...(seo.search_visibility === "noindex" && { robots: { index: false, follow: true } }),
    openGraph: { title, description, url: pageUrl.href, images },
    twitter: { card: images.length ? "summary_large_image" : "summary", title, description, images },
  };
}

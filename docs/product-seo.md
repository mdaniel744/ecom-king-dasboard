# Product SEO

## Dashboard setup

Run [setup-product-seo-media.sql](../scripts/setup-product-seo-media.sql) once in the target Supabase project's SQL editor, including installations that ran the older version. The script is repeatable. Refresh the editor afterwards. Local demo mode uses in-memory records instead.

**Products → All products → Edit → Search Engine Listing** also appears when creating a product or editing a family variant. Enter up to 30 private tags (80 characters each) with commas or Enter. The focus keyphrase is an editorial check against the title and copy, not a public keywords field. Neither it nor tags are sent to the AI writer, published as an archive, or added to Merchant feeds. The barcode field is in Google Merchant.

Existing title, description, slug, translated copy, GTIN and media fields stay on their existing records. The new settings live in a server-only `product_seo` row for the exact store and product. The dashboard's authenticated Excel, CSV and JSON backups include them in `seo_settings`; treat backups as private. Blank or missing settings leave existing data alone on import. An explicit `{}` resets the settings.

## Storefront integration

This repository hosts the dashboard, not the separate storefront product pages. To use the overrides in a Next.js storefront, share the server-side helpers in [product-seo.ts](../lib/product-seo.ts) and [product-seo-store.ts](../lib/product-seo-store.ts) or implement the same mapping. Do not expose the service key or raw settings to browser clients.

In the product page's `generateMetadata`, first load the published, eligible product using the storefront's normal store and language checks. Use its verified store ID, resolved local URL, translated text and media:

```ts
const { settings, error } = await getProductSeo(store.id, product.id);
if (error) throw new Error("Could not load product search settings");
const metadata = productPageMetadata({
  url: localizedProductUrl,
  locale,
  title: localized.meta_title || localized.name,
  description: localized.meta_description || localized.short_description || "",
  images: product.images.map((url, i) => ({ url, alt: product.image_alts?.[i] || "" })),
}, settings ?? productSeoSchema.parse({}));
// Preserve existing language alternates and any stricter page visibility rules.
return metadata;
```

Merge these values into existing page metadata rather than discarding hreflang or other storefront-specific fields. Custom canonical paths and sharing text apply to the saved writing language only. Other locales use their own URL and copy. A missing sharing image falls back to the primary photo. The noindex choice applies to all languages; exclude those products from the storefront sitemap as well. It does not change publication status, checkout eligibility or Merchant feed inclusion.

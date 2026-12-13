"use client";

import { useState } from "react";
import { CheckCircle2, CircleDashed, ChevronDown, Plus, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { isValidMerchantGtin } from "@/lib/product-identifiers";
import { productSeoSchema, productTags, type ProductSeoState } from "@/lib/product-seo";
import type { ProductMediaItem } from "./product-media-manager";

export function GtinField({ value, initial, onChange }: {
  value: string; initial: string; onChange: (gtin: string) => void;
}) {
  const invalid = Boolean(value.trim() && !isValidMerchantGtin(value.trim()));
  return (
    <div className="space-y-1.5">
      <Label htmlFor="gtin">GTIN / EAN / UPC</Label>
      <Input id="gtin" name={value !== initial ? "gtin" : undefined} inputMode="numeric"
        value={value} onChange={event => onChange(event.target.value)}
        aria-invalid={invalid} aria-describedby="gtin-hint" />
      <p id="gtin-hint" className={invalid ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
        {invalid ? "Check the barcode. Use an assigned 8, 12, 13 or 14 digit GTIN."
          : "Use the manufacturer’s barcode. Leave blank if unknown."}
      </p>
    </div>
  );
}

type SeoFieldProps = {
  state: ProductSeoState;
  locale: string;
  title: string;
  description: string;
  media: ProductMediaItem[];
  focusPhrase: string;
  onFocusPhraseChange: (value: string) => void;
  suggestions: string[];
};

const selectStyle = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm";
const summaryStyle = "flex cursor-pointer list-none items-center justify-between py-3 text-sm font-medium [&::-webkit-details-marker]:hidden";

export function ProductSeoFields({ state, locale, media, title, description, focusPhrase, onFocusPhraseChange, suggestions }: SeoFieldProps) {
  const [initial] = useState(() => state.settings ?? productSeoSchema.parse({}));
  const [seo, setSeo] = useState(initial);
  const [draft, setDraft] = useState("");
  const tags = productTags([...seo.product_tags, draft].join(","));
  const choices = productTags(suggestions.filter(value => value.length <= 60 && !/[<>,]/.test(value)).join(","))
    .filter(value => !tags.some(tag => tag.toLowerCase() === value.toLowerCase())).slice(0, 4);
  const shared = media.find(item => item.url === seo.social_image);
  const preview = shared ?? media[0];
  const overrideLocale = ((seo.canonical_path || seo.social_title || seo.social_description) && seo.locale) || locale;
  const settings = {
    ...seo, product_tags: tags, focus_keyphrase: focusPhrase, social_image: shared?.url ?? "",
  };
  const changed = JSON.stringify(settings) !== JSON.stringify(initial);
  const parsed = productSeoSchema.safeParse(settings);

  function addTags(value: string) {
    setSeo({ ...seo, product_tags: productTags([...seo.product_tags, value].join(",")) });
    setDraft("");
  }

  if (state.error) return <p role="status" className="rounded-lg border p-3 text-sm text-muted-foreground">{state.error}</p>;

  return (
    <>
      {changed && <input type="hidden" name="seo_settings" value={JSON.stringify(settings)} />}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="product_tags">Product tags</Label>
          <span className="text-xs text-muted-foreground">Private · {tags.length}/30</span>
        </div>
        {!!seo.product_tags.length && (
          <div className="flex flex-wrap gap-1.5">
            {seo.product_tags.map(tag => (
              <button type="button" key={tag} aria-label={"Remove tag " + tag}
                className="inline-flex max-w-full items-center gap-1 rounded-md bg-primary/10 px-2 py-1 text-xs text-primary hover:bg-primary/20"
                onClick={() => setSeo({ ...seo, product_tags: seo.product_tags.filter(item => item !== tag) })}>
                <span className="truncate">{tag}</span><X className="size-3 shrink-0" />
              </button>
            ))}
          </div>
        )}
        <Input id="product_tags" placeholder="Separate tags with commas or press Enter" value={draft}
          onChange={event => {
            const value = event.target.value;
            const end = value.lastIndexOf(",");
            if (end !== -1) addTags(value.slice(0, end));
            setDraft(value.slice(end + 1));
          }}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              addTags(draft);
            }
          }} />
        {!!choices.length && tags.length < 30 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>Suggested</span>
            {choices.map(choice => (
              <button key={choice} type="button" className="inline-flex max-w-full items-center gap-1 text-primary hover:underline"
                onClick={() => addTags(draft + "," + choice)}>
                <Plus className="size-3 shrink-0" /><span className="truncate">{choice}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="focus_keyphrase">Focus keyphrase</Label>
        <Input id="focus_keyphrase" value={focusPhrase} maxLength={120} placeholder="Main phrase to check in your copy"
          onChange={event => onFocusPhraseChange(event.target.value)} />
      </div>
      <div className="divide-y border-y">
        <details className="group">
          <summary className={summaryStyle}>
            Social sharing
            <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
          </summary>
          <div className="space-y-3 pb-4">
            <p className="text-xs text-muted-foreground">Custom text: {overrideLocale.toUpperCase()}. Other languages use their search listings.</p>
            <Label htmlFor="social_title">Social title</Label>
            <Input id="social_title" maxLength={200} placeholder={title || "Use search title"}
              value={seo.social_title} onChange={e => setSeo({ ...seo, social_title: e.target.value, locale: overrideLocale })} />
            <Label htmlFor="social_description">Social description</Label>
            <Textarea id="social_description" maxLength={500} placeholder={description || "Use search description"}
              value={seo.social_description} onChange={e => setSeo({ ...seo, social_description: e.target.value, locale: overrideLocale })} />
            <Label htmlFor="social_image">Sharing image</Label>
            <select className={selectStyle} id="social_image" value={settings.social_image}
              onChange={e => setSeo({ ...seo, social_image: e.target.value })}>
              <option value="">Use primary photo</option>
              {media.map((item, i) => <option key={item.id} value={item.url}>
                {i + 1}. {item.title || item.alt || "Product photo"}
              </option>)}
            </select>
            <div className="flex items-center gap-3 overflow-hidden rounded-lg border p-2">
              {preview && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={preview.url} alt="" className="size-16 rounded object-cover" referrerPolicy="no-referrer" />
              )}
              <div className="min-w-0 text-sm">
                <p className="truncate font-medium">{seo.social_title || title || "Social preview"}</p>
                <p className="line-clamp-2 break-words text-xs text-muted-foreground">{seo.social_description || description}</p>
              </div>
            </div>
          </div>
        </details>
        <details className="group">
          <summary className={summaryStyle}>
            Canonical URL &amp; indexing
            <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
          </summary>
          <div className="space-y-3 pb-4">
            <Label htmlFor="canonical_path">Canonical path ({overrideLocale.toUpperCase()})</Label>
            <Input id="canonical_path" value={seo.canonical_path} maxLength={1000}
              placeholder="Default: this product’s URL" onChange={e => setSeo({ ...seo, canonical_path: e.target.value, locale: overrideLocale })} />
            <p className="text-xs text-muted-foreground">Only for duplicate pages. Use a path on this store, e.g. /products/example.</p>
            <Label htmlFor="search_visibility">Search visibility</Label>
            <select className={selectStyle} id="search_visibility" value={seo.search_visibility}
              onChange={e => setSeo({ ...seo, search_visibility: e.target.value === "noindex" ? "noindex" : "default" })}>
              <option value="default">Follow storefront defaults</option>
              <option value="noindex">Exclude from search (noindex, follow)</option>
            </select>
            <p className="text-xs text-muted-foreground">Applies to all languages on connected storefronts. This does not unpublish the product.</p>
          </div>
        </details>
      </div>
      {seo.search_visibility === "noindex" && <p className="text-xs text-amber-700">Excluded from search on connected storefronts.</p>}
      {!parsed.success && <p role="alert" className="text-xs text-destructive">{parsed.error.issues[0].message}</p>}
    </>
  );
}

export function SeoChecks({ title, description, slug, media, focusPhrase, copy, hasIdentifier }: {
  title: string; description: string; slug: string; media: ProductMediaItem[];
  focusPhrase: string; copy: string; hasIdentifier: boolean;
}) {
  const missingAlt = media.filter(item => !item.alt.trim()).length;
  const checks: [string, boolean, string][] = [
    ["Product URL", Boolean(slug), "slug"],
    ["Search title", Boolean(title.trim()), "meta_title"],
    ["Search description", Boolean(description.trim()), "meta_description"],
    [!media.length ? "Product photo" : missingAlt ? "Missing alt text: " + missingAlt : "Image alt text", !!media.length && !missingAlt, "product-media"],
    ["GTIN or brand + MPN", hasIdentifier, "gtin"],
  ];
  if (focusPhrase.trim()) {
    const normalize = (value: string) => value.normalize("NFC").toLowerCase().trim().replace(/\s+/g, " ");
    const phrase = normalize(focusPhrase);
    checks.push(["Phrase in search title", normalize(title).includes(phrase), "meta_title"],
      ["Phrase in product copy", normalize(copy).includes(phrase), "short_description"]);
  }

  function goTo(id: string) {
    const element = document.getElementById(id);
    element?.closest("details")?.setAttribute("open", "");
    element?.focus();
    element?.scrollIntoView({ block: "center" });
  }

  return (
    <div className="mt-5 space-y-2 border-t pt-4">
      <p className="text-sm font-medium">Listing checks</p>
      {checks.map(([label, done, id]) => (
        <button key={label} type="button" onClick={() => goTo(id)}
          className="flex w-full items-center gap-2 text-left text-xs text-muted-foreground hover:text-foreground hover:underline">
          {done ? <CheckCircle2 className="size-4 text-emerald-600" /> : <CircleDashed className="size-4 text-amber-600" />}
          <span className="sr-only">{done ? "Complete: " : "Review: "}</span>{label}
        </button>
      ))}
    </div>
  );
}

import "server-only";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { translateText, TranslationError } from "@/lib/translate";
import { syncTranslations, type TranslationSyncSummary } from "@/lib/translation-sync";
import {
  PRODUCT_CONTENT_FIELDS,
  OLBORG_STORE_ID,
  olborgCopyLocale,
  resolveIncomingProductLocale,
  usesKarivProductLanguagePolicy,
  type ProductContentField,
  type ProductContentValues,
} from "@/lib/product-content-language";
import type { Product, Store } from "@/lib/types";
import { editorOriginRows, type OriginField } from "./kariv-merchant-text-origin.ts";

type IncomingTranslation = {
  fieldName: ProductContentField | OriginField;
  locale: string;
  value: string;
  translator?: "ai";
};

export type PreparedProductContent = {
  actualLocale: string;
  primary: ProductContentValues;
  incomingTranslations: IncomingTranslation[];
};

export function hasGermanSourceCopy(product: Partial<ProductContentValues>) {
  return [product.name, product.description, product.short_description, product.google_title, product.google_description]
    .some(value => olborgCopyLocale(value) === "de");
}

export function productContentValues(product: Pick<Product, ProductContentField>): ProductContentValues {
  return Object.fromEntries(
    PRODUCT_CONTENT_FIELDS.map((field) => [field, product[field] ?? null])
  ) as ProductContentValues;
}

export function changedProductContentFields(
  before: Partial<ProductContentValues> | null | undefined,
  after: ProductContentValues
): ProductContentField[] {
  if (!before) return [];
  return PRODUCT_CONTENT_FIELDS.filter(
    (field) => String(before[field] ?? "").trim() !== String(after[field] ?? "").trim()
  );
}

/**
 * Translate an enabled writing language into the configured source language
 * before saving. Preserve the original target-language copy for that market.
 */
export async function prepareProductContentForSave({
  store,
  declaredLocale,
  fields,
  categoryPath,
  editorForm,
}: {
  store: Store;
  declaredLocale?: string | null;
  fields: ProductContentValues;
  categoryPath?: string | null;
  editorForm?: FormData;
}): Promise<PreparedProductContent> {
  const sourceLocale = store.google_content_language.trim().toLowerCase() || "en";
  const actualLocale = resolveIncomingProductLocale({ store, declaredLocale, fields });
  const olborg = store.id === OLBORG_STORE_ID;
  if (!usesKarivProductLanguagePolicy(store) && !olborg) {
    return { actualLocale, primary: fields, incomingTranslations: [] };
  }
  if (olborg) {
    for (const key of ["name", "description", "short_description", "google_title", "google_description"] as const) {
      const language = olborgCopyLocale(fields[key]);
      if (language && language !== actualLocale) throw new TranslationError("Check the writing language of " + key);
    }
  }
  if (actualLocale === sourceLocale) {
    const incomingTranslations = editorForm && !olborg ? editorOriginRows(editorForm, fields, fields, actualLocale, sourceLocale) : [];
    return { actualLocale, primary: fields, incomingTranslations };
  }

  const primary = { ...fields };
  const incomingTranslations: IncomingTranslation[] = [];
  for (const fieldName of PRODUCT_CONTENT_FIELDS) {
    const value = fields[fieldName]?.trim();
    if (!value) continue;
    primary[fieldName] = await translateText({
      text: value,
      sourceLocale: actualLocale,
      targetLocale: sourceLocale,
      fieldRole: fieldName,
      categoryPath,
      storeId: store.id,
      isHtml: fieldName === "description",
      preserveListingVoice: fieldName === "description",
    });
    if (olborg && (!primary[fieldName]?.trim() || olborgCopyLocale(primary[fieldName]) === "de")) {
      throw new TranslationError("Missing Polish translation for " + fieldName);
    }
    incomingTranslations.push({ fieldName, locale: actualLocale, value });
  }

  if (editorForm && !olborg) incomingTranslations.push(...editorOriginRows(editorForm, fields, primary, actualLocale, sourceLocale));
  return { actualLocale, primary, incomingTranslations };
}

/** Store the operator's declared-language copy without touching other rows. */
export async function saveIncomingProductTranslations(
  store: Store,
  productId: string,
  translations: IncomingTranslation[]
) {
  if (translations.length === 0) return;
  const { error } = await supabaseAdmin.from("translations").upsert(
    translations.map((translation) => ({
      store_id: store.id,
      entity_type: "product",
      entity_id: productId,
      field_name: translation.fieldName,
      locale: translation.locale,
      value: translation.value,
      // Ordinary input is reviewer-approved and locked. Separate origin
      // records identify an exact generative source regardless of that lock.
      translator: translation.translator ?? "human",
    })),
    { onConflict: "entity_type,entity_id,field_name,locale" }
  );
  if (error) throw new Error(`Product translations could not be saved: ${error.message}`);
  // Best-effort because older deployments may not have this optional column.
  const reviewed = translations.filter((translation) => !translation.translator);
  for (const locale of new Set(reviewed.map((translation) => translation.locale))) {
    await supabaseAdmin.from("translations").update({ needs_review: false })
      .eq("store_id", store.id).eq("entity_type", "product").eq("entity_id", productId).eq("locale", locale)
      .in("field_name", reviewed.filter((translation) => translation.locale === locale).map((translation) => translation.fieldName));
  }
}

export async function syncProductTranslations(
  store: Store,
  product: Product,
  options?: { onlyMissing?: boolean; sourceChangedFields?: ProductContentField[] }
): Promise<TranslationSyncSummary> {
  let categoryPath: string | null = null;
  if (product.category_id) {
    const { data: category } = await supabaseAdmin
      .from("categories")
      .select("name, parent_id")
      .eq("id", product.category_id)
      .eq("store_id", store.id)
      .maybeSingle();
    if (category?.parent_id) {
      const { data: parent } = await supabaseAdmin
        .from("categories")
        .select("name")
        .eq("id", category.parent_id)
        .eq("store_id", store.id)
        .maybeSingle();
      categoryPath = parent ? `${parent.name} > ${category.name}` : category.name;
    } else {
      categoryPath = category?.name ?? null;
    }
  }

  return syncTranslations({
    store,
    entityType: "product",
    entityId: product.id,
    categoryPath,
    htmlFields: ["description"],
    // Fill gaps on every save; only changed AI fields need regeneration.
    onlyMissing: options?.onlyMissing ?? true,
    sourceChangedFields: options?.sourceChangedFields,
    fields: productContentValues(product),
  });
}

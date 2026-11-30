"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { getCurrentStore } from "@/lib/get-current-store";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { slugify } from "@/lib/slug";
import {
  upsertGoogleProduct,
  GoogleMerchantConfigError,
  GoogleMerchantValidationError,
} from "@/lib/google-merchant";
import { checkProductForMerchant, hasBlockingIssues } from "@/lib/merchant-rules";
import { validate, validateId, ValidationError } from "@/lib/validation";
import { merchantApparelIssues, updateMerchantApparel, type MerchantApparelField } from "@/lib/merchant-apparel";
import { ok, toActionResult, type ActionResult } from "@/lib/action-result";
import { convertPriceForMarket, CurrencyConversionError } from "@/lib/market-pricing";
import { getStoreMarketPricing, isKarivMerchantStore } from "@/lib/merchant-locales";
import { queueKarivReconciliation } from "@/lib/kariv-gmc-queue";
import { buildMerchantProductType } from "@/lib/merchant-product-type";
import { TranslationError } from "@/lib/translate";
import {
  prepareProductContentForSave,
  changedProductContentFields,
  productContentValues,
  saveIncomingProductTranslations,
  syncProductTranslations,
} from "@/lib/product-translation-workflow";
import type { Product, ProductCondition, ProductStatus, Store } from "@/lib/types";

const productPayloadSchema = z.object({
  name: z.string().trim().min(1, "Title is required").max(500, "Title is too long"),
  slug: z.string().min(1).max(500),
  short_description: z.string().trim().max(500, "Short description is too long (max 500 characters)").nullable(),
  description: z.string().trim().max(10000, "Description is too long").nullable(),
  meta_title: z.string().trim().max(200, "SEO meta title is too long").nullable(),
  meta_description: z.string().trim().max(500, "SEO meta description is too long").nullable(),
  price: z.number("Price must be a number").finite().min(0, "Price can't be negative").nullable(),
  sale_price: z.number("Sale price must be a number").finite().min(0, "Sale price can't be negative").nullable(),
  currency: z.string().trim().length(3, "Currency must be a 3-letter code, e.g. USD"),
  sku: z.string().trim().max(200, "SKU is too long").nullable(),
  stock_quantity: z.number("Stock quantity must be a number").int("Stock quantity must be a whole number").min(0, "Stock quantity can't be negative"),
  status: z.enum(["draft", "active", "archived"]),
  condition: z.enum(["new", "used", "refurbished"]),
  brand: z.string().trim().max(200, "Brand is too long").nullable(),
  mpn: z.string().trim().max(200, "MPN is too long").nullable(),
  google_product_category: z.string().trim().max(500, "Google product category is too long").nullable(),
  google_title: z.string().trim().max(150, "Google title is too long — Google truncates past 150 characters").nullable(),
  google_description: z.string().trim().max(5000, "Google description is too long").nullable(),
  is_featured: z.boolean(),
  badge: z.string().trim().max(100, "Badge text is too long (max 100 characters)").nullable(),
  category_id: z.string().uuid("Choose a valid category").nullable(),
  brand_id: z.string().uuid("Choose a valid brand").nullable(),
  collection_id: z.string().uuid("Choose a valid collection").nullable(),
  family_id: z.string().uuid("Choose a valid product family").nullable(),
  reference_number: z.string().trim().max(200, "Reference number is too long").nullable(),
  images: z.array(z.string().trim().min(1).max(2000)).max(20, "Maximum 20 images"),
  image_titles: z.array(z.string().trim().max(500)).max(20),
  image_alts: z.array(z.string().trim().max(500)).max(20),
  image_descriptions: z.array(z.string().trim().max(2000)).max(20),
  attributes: z.record(z.string(), z.string()),
});

/** Confirms a brand_id/collection_id/family_id a form submitted actually
 * belongs to this store, so a crafted request can't attach another store's
 * row. */
const OWNERSHIP_LABEL = { brands: "brand", collections: "collection", product_families: "product family" } as const;

async function assertOwnedByStore(table: keyof typeof OWNERSHIP_LABEL, id: string | null, storeId: string) {
  if (!id) return;
  const { data } = await supabaseAdmin.from(table).select("id").eq("id", id).eq("store_id", storeId).maybeSingle();
  if (!data) throw new Error(`That ${OWNERSHIP_LABEL[table]} doesn't belong to this store.`);
}

function parseAttributes(formData: FormData): Record<string, string> {
  const keys = formData.getAll("attr_key") as string[];
  const values = formData.getAll("attr_value") as string[];
  const attributes: Record<string, string> = {};
  keys.forEach((key, i) => {
    const trimmedKey = key.trim();
    const value = (values[i] ?? "").trim();
    if (trimmedKey && value) attributes[trimmedKey] = value;
  });
  return attributes;
}

function parseProductMedia(formData: FormData) {
  const urls = formData.getAll("images") as string[];
  const titles = formData.getAll("image_titles") as string[];
  const alts = formData.getAll("image_alts") as string[];
  const descriptions = formData.getAll("image_descriptions") as string[];

  return urls
    .map((url, index) => ({
      url: url.trim(),
      title: (titles[index] ?? "").trim(),
      alt: (alts[index] ?? "").trim(),
      description: (descriptions[index] ?? "").trim(),
    }))
    .filter((item) => item.url);
}

async function buildProductPayload(formData: FormData, storeId: string) {
  const name = (formData.get("name") as string)?.trim() ?? "";
  const rawSlug = (formData.get("slug") as string)?.trim();
  const referenceNumber = (formData.get("reference_number") as string)?.trim() || null;
  const explicitMpn = (formData.get("mpn") as string)?.trim() || null;
  const priceRaw = formData.get("price") as string;
  const salePriceRaw = formData.get("sale_price") as string;
  const categoryId = formData.get("category_id") as string;
  const brandId = (formData.get("brand_id") as string) || null;
  const collectionId = (formData.get("collection_id") as string) || null;
  const familyId = (formData.get("family_id") as string) || null;
  const media = parseProductMedia(formData);
  let attributeEntries = Object.entries(parseAttributes(formData));
  for (const field of ["color", "gender", "age_group", "material"] as MerchantApparelField[]) {
    const inputName = `google_${field}`;
    if (!formData.has(inputName)) continue;
    const value = String(formData.get(inputName) ?? "").trim();
    attributeEntries = updateMerchantApparel(attributeEntries, field, (field === "gender" || field === "age_group") && value === "none" ? "" : value);
  }
  const attributes = Object.fromEntries(attributeEntries);
  const apparelIssues = merchantApparelIssues(attributes);
  if (apparelIssues.length) {
    throw new ValidationError("Review the Google Merchant apparel details.", Object.fromEntries(
      apparelIssues.map((issue) => [`google_${issue.field}`, issue.message])
    ));
  }

  await assertOwnedByStore("brands", brandId, storeId);
  await assertOwnedByStore("collections", collectionId, storeId);
  await assertOwnedByStore("product_families", familyId, storeId);

  return validate(productPayloadSchema, {
    name,
    slug: slugify(rawSlug || name),
    short_description: (formData.get("short_description") as string) || null,
    description: (formData.get("description") as string) || null,
    meta_title: (formData.get("meta_title") as string)?.trim() || null,
    meta_description: (formData.get("meta_description") as string)?.trim() || null,
    price: priceRaw ? Number(priceRaw) : null,
    sale_price: salePriceRaw ? Number(salePriceRaw) : null,
    currency: (formData.get("currency") as string) || "USD",
    sku: (formData.get("sku") as string) || null,
    stock_quantity: Number(formData.get("stock_quantity") || 0),
    status: (formData.get("status") as ProductStatus) || "draft",
    condition: (formData.get("condition") as ProductCondition) || "new",
    brand: (formData.get("brand") as string) || null,
    mpn: explicitMpn || referenceNumber,
    google_product_category: (formData.get("google_product_category") as string) || null,
    google_title: (formData.get("google_title") as string)?.trim() || null,
    google_description: (formData.get("google_description") as string)?.trim() || null,
    is_featured: formData.get("is_featured") === "on",
    badge: (formData.get("badge") as string)?.trim() || null,
    category_id: categoryId || null,
    brand_id: brandId,
    collection_id: collectionId,
    family_id: familyId,
    reference_number: referenceNumber,
    images: media.map((item) => item.url),
    image_titles: media.map((item) => item.title),
    image_alts: media.map((item) => item.alt),
    image_descriptions: media.map((item) => item.description),
    attributes,
  });
}

function productSaveError(err: unknown): ActionResult<never> {
  if (err instanceof TranslationError) {
    return {
      success: false,
      error: "The product was not saved because its selected writing language could not be translated. Check the translation service and try again.",
      fieldErrors: {},
    };
  }
  return toActionResult(err);
}

export async function createProduct(formData: FormData): Promise<ActionResult> {
  try {
    const store = await getCurrentStore();
    const rawPayload = await buildProductPayload(formData, store.id);
    const prepared = await prepareProductContentForSave({
      store,
      declaredLocale: formData.get("content_language") as string | null,
      fields: productContentValues(rawPayload),
      categoryPath: await buildMerchantProductType(store.id, rawPayload.category_id),
    });
    const payload = { ...rawPayload, ...prepared.primary };

    const { data: product, error } = await supabaseAdmin
      .from("products")
      .insert({ ...payload, store_id: store.id })
      .select()
      .single();

    if (error) throw error;

    await saveIncomingProductTranslations(store, product.id, prepared.incomingTranslations);
    after(async () => {
      await syncProductTranslations(store, product as Product);
    });
    revalidatePath("/dashboard/products");
    revalidatePath("/dashboard/product-families");
    if (payload.family_id) {
      revalidatePath(`/dashboard/product-families/${payload.family_id}`);
    }
    return ok();
  } catch (err) {
    return productSaveError(err);
  }
}

export async function updateProduct(productId: string, formData: FormData): Promise<ActionResult> {
  try {
    productId = validateId(productId);
    const store = await getCurrentStore();
    const rawPayload = await buildProductPayload(formData, store.id);
    const prepared = await prepareProductContentForSave({
      store,
      declaredLocale: formData.get("content_language") as string | null,
      fields: productContentValues(rawPayload),
      categoryPath: await buildMerchantProductType(store.id, rawPayload.category_id),
    });
    const payload = { ...rawPayload, ...prepared.primary };
    const { data: existingProduct } = await supabaseAdmin
      .from("products")
      .select("family_id, name, short_description, description, meta_title, meta_description, badge, google_title, google_description")
      .eq("id", productId)
      .eq("store_id", store.id)
      .maybeSingle();

    const { data: product, error } = await supabaseAdmin
      .from("products")
      .update(payload)
      .eq("id", productId)
      .eq("store_id", store.id)
      .select()
      .single();

    if (error) throw error;

    await saveIncomingProductTranslations(store, product.id, prepared.incomingTranslations);
    const sourceChangedFields =
      prepared.actualLocale === store.google_content_language
        ? changedProductContentFields(existingProduct, prepared.primary)
        : [];
    after(async () => {
      await syncProductTranslations(store, product as Product, {
        onlyMissing: prepared.actualLocale === store.google_content_language,
        sourceChangedFields,
      });
    });
    revalidatePath("/dashboard/products");
    revalidatePath("/dashboard/product-families");
    for (const familyId of new Set([existingProduct?.family_id, payload.family_id])) {
      if (familyId) revalidatePath(`/dashboard/product-families/${familyId}`);
    }
    return ok();
  } catch (err) {
    return productSaveError(err);
  }
}

export type ProductTranslationRetryResult = {
  attempted: number;
  succeeded: number;
  failed: number;
  skipped: number;
};

export async function retryProductTranslations(
  productId: string
): Promise<ActionResult<ProductTranslationRetryResult>> {
  try {
    productId = validateId(productId);
    const store = await getCurrentStore();
    const { data: product, error } = await supabaseAdmin
      .from("products")
      .select("*")
      .eq("id", productId)
      .eq("store_id", store.id)
      .single();
    if (error || !product) throw error ?? new Error("Product not found.");

    const result = await syncProductTranslations(store, product as Product);
    revalidatePath(`/dashboard/products/${productId}/edit`);
    return ok({
      attempted: result.attempted,
      succeeded: result.succeeded,
      failed: result.failures.length,
      skipped: result.skipped,
    });
  } catch (err) {
    return toActionResult(err);
  }
}

const marketPricePreviewSchema = z.object({
  price: z.number().finite().positive().max(1_000_000_000_000),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
});

export type MarketPricePreview = {
  market: string;
  amount: number;
  currency: string;
  vatRate: number;
};

export async function previewMarketPrices(input: {
  price: number;
  currency: string;
}): Promise<ActionResult<MarketPricePreview[]>> {
  try {
    const values = marketPricePreviewSchema.parse(input);
    const store = await getCurrentStore();
    const configuredMarkets = getStoreMarketPricing(store);
    const previews = await Promise.all(
      configuredMarkets.map(async ({ market }) => ({
        market,
        ...(await convertPriceForMarket(values.price, values.currency, market, store)),
      }))
    );
    return ok(previews);
  } catch (err) {
    if (err instanceof CurrencyConversionError) {
      return { success: false, error: err.message, fieldErrors: {} };
    }
    return toActionResult(err);
  }
}

export async function deleteProduct(productId: string): Promise<ActionResult> {
  try {
    productId = validateId(productId);
    const store = await getCurrentStore();
    const { data: product } = await supabaseAdmin
      .from("products")
      .select("family_id")
      .eq("id", productId)
      .eq("store_id", store.id)
      .maybeSingle();

    const { error } = await supabaseAdmin
      .from("products")
      .delete()
      .eq("id", productId)
      .eq("store_id", store.id);

    if (error) throw error;

    revalidatePath("/dashboard/products");
    revalidatePath("/dashboard/product-families");
    if (product?.family_id) {
      revalidatePath(`/dashboard/product-families/${product.family_id}`);
    }
    return ok();
  } catch (err) {
    return toActionResult(err);
  }
}

const bulkCatalogActionSchema = z
  .object({
    productIds: z.array(z.string().uuid()).max(500),
    familyIds: z.array(z.string().uuid()).max(500),
    operation: z.enum(["draft", "delete"]),
  })
  .refine(({ productIds, familyIds }) => productIds.length + familyIds.length > 0, {
    message: "Select at least one product.",
  })
  .refine(({ productIds, familyIds }) => productIds.length + familyIds.length <= 500, {
    message: "You can manage up to 500 products at once.",
  });

export async function manageCatalogProducts(input: {
  productIds: string[];
  familyIds: string[];
  operation: "draft" | "delete";
}): Promise<ActionResult<{ affectedEntries: number; affectedProducts: number }>> {
  try {
    const parsed = bulkCatalogActionSchema.parse({
      ...input,
      productIds: Array.from(new Set(input.productIds)),
      familyIds: Array.from(new Set(input.familyIds)),
    });
    const store = await getCurrentStore();

    const [ownedProductsResult, ownedFamiliesResult] = await Promise.all([
      parsed.productIds.length > 0
        ? supabaseAdmin
            .from("products")
            .select("id")
            .eq("store_id", store.id)
            .in("id", parsed.productIds)
        : Promise.resolve({ data: [], error: null }),
      parsed.familyIds.length > 0
        ? supabaseAdmin
            .from("product_families")
            .select("id")
            .eq("store_id", store.id)
            .in("id", parsed.familyIds)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (ownedProductsResult.error) throw ownedProductsResult.error;
    if (ownedFamiliesResult.error) throw ownedFamiliesResult.error;

    const productIds = (ownedProductsResult.data ?? []).map((row) => row.id);
    const familyIds = (ownedFamiliesResult.data ?? []).map((row) => row.id);
    let affectedProducts = 0;

    if (parsed.operation === "draft") {
      const draftUpdate = {
        status: "draft" as const,
        google_sync_status: "not_synced" as const,
        google_product_id: null,
        google_sync_error: null,
      };

      if (productIds.length > 0) {
        const { data, error } = await supabaseAdmin
          .from("products")
          .update(draftUpdate)
          .eq("store_id", store.id)
          .in("id", productIds)
          .select("id");
        if (error) throw error;
        affectedProducts += data?.length ?? 0;
      }

      if (familyIds.length > 0) {
        const { data: variants, error: variantError } = await supabaseAdmin
          .from("products")
          .update(draftUpdate)
          .eq("store_id", store.id)
          .in("family_id", familyIds)
          .select("id");
        if (variantError) throw variantError;
        affectedProducts += variants?.length ?? 0;

        const { error: familyError } = await supabaseAdmin
          .from("product_families")
          .update({ status: "draft" })
          .eq("store_id", store.id)
          .in("id", familyIds);
        if (familyError) throw familyError;
      }
    } else {
      if (productIds.length > 0) {
        const { data, error } = await supabaseAdmin
          .from("products")
          .delete()
          .eq("store_id", store.id)
          .in("id", productIds)
          .select("id");
        if (error) throw error;
        affectedProducts += data?.length ?? 0;
      }

      if (familyIds.length > 0) {
        const { data: variants, error: variantError } = await supabaseAdmin
          .from("products")
          .delete()
          .eq("store_id", store.id)
          .in("family_id", familyIds)
          .select("id");
        if (variantError) throw variantError;
        affectedProducts += variants?.length ?? 0;

        const { error: familyError } = await supabaseAdmin
          .from("product_families")
          .delete()
          .eq("store_id", store.id)
          .in("id", familyIds);
        if (familyError) throw familyError;
      }
    }

    revalidatePath("/dashboard/products");
    revalidatePath("/dashboard/product-families");
    for (const familyId of familyIds) {
      revalidatePath(`/dashboard/product-families/${familyId}`);
    }

    return ok({
      affectedEntries: productIds.length + familyIds.length,
      affectedProducts,
    });
  } catch (err) {
    if (err instanceof TranslationError) {
      return {
        success: false,
        error: "The product was not saved because its selected writing language could not be translated. Check the translation service and try again.",
        fieldErrors: {},
      };
    }
    return toActionResult(err);
  }
}

type SyncOutcome = { success: boolean; queued?: boolean; error?: string };

/**
 * Syncs one already-fetched product to Google and persists the resulting
 * status/error. Shared by the single-product and bulk-sync entry points so
 * both write identical, correct status — don't duplicate this logic inline.
 */
async function syncSingleProduct(
  store: Store,
  product: Product
): Promise<SyncOutcome> {
  try {
    const productType = await buildMerchantProductType(store.id, product.category_id);
    const result = await upsertGoogleProduct(store, product, productType);

    await supabaseAdmin
      .from("products")
      .update({
        google_sync_status: "synced",
        google_product_id: result.name,
        google_sync_error: null,
      })
      .eq("id", product.id)
      .eq("store_id", store.id);

    return { success: true };
  } catch (err) {
    const message =
      err instanceof GoogleMerchantConfigError || err instanceof GoogleMerchantValidationError
        ? err.message
        : `Google Merchant sync failed: ${err instanceof Error ? err.message : String(err)}`;

    await supabaseAdmin
      .from("products")
      .update({ google_sync_status: "error", google_sync_error: message })
      .eq("id", product.id)
      .eq("store_id", store.id);

    return { success: false, error: message };
  }
}

export async function syncProductToGoogle(productId: string): Promise<SyncOutcome> {
  productId = validateId(productId);
  const store = await getCurrentStore();
  if (isKarivMerchantStore(store)) {
    const { error } = await queueKarivReconciliation(supabaseAdmin, productId);
    revalidatePath("/dashboard/products");
    return error ? { success: false, error } : { success: true, queued: true };
  }

  const { data: product, error: fetchError } = await supabaseAdmin
    .from("products")
    .select("*")
    .eq("id", productId)
    .eq("store_id", store.id)
    .single();

  if (fetchError || !product) {
    return { success: false, error: "Product not found." };
  }

  const outcome = await syncSingleProduct(store, product as Product);
  revalidatePath("/dashboard/products");
  return outcome;
}

export type BulkSyncResult = {
  productId: string;
  name: string;
  status: "synced" | "skipped" | "failed";
  error?: string;
};

export type BulkSyncReport =
  | { kind: "queued"; queued: number; error?: string }
  | { kind: "processed"; results: BulkSyncResult[]; error?: string };

// The Google service account credential is shared across every tenant on
// the platform (see CLAUDE.md) — these bound how much of that shared quota
// a single store's bulk sync click can consume in one run. Since
// upsertGoogleProduct now submits once per (market x locale) combination
// internally (paced with its own small delay), a single "product" here can
// mean several real API calls — this delay is on top of that, between
// products, not a replacement for it.
const MAX_BULK_SYNC = 200;
const BULK_SYNC_DELAY_MS = 150;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Syncs every product in the store, skipping (without calling Google) any
 * product the deterministic rules engine already knows will be rejected —
 * this avoids burning API calls on known-bad data and gives the user a
 * precise reason for every product that didn't end up synced. Capped and
 * throttled (see constants above) since this hits a service account shared
 * by every tenant, not just this store.
 */
export async function syncAllProductsToGoogle(): Promise<BulkSyncReport> {
  const store = await getCurrentStore();
  if (isKarivMerchantStore(store)) {
    const outcome = await queueKarivReconciliation(supabaseAdmin);
    revalidatePath("/dashboard/products");
    return { kind: "queued", ...outcome };
  }

  const { data: allProducts, error } = await supabaseAdmin
    .from("products")
    .select("*")
    .eq("store_id", store.id)
    .limit(MAX_BULK_SYNC);

  if (error || !allProducts) return { kind: "processed", results: [], error: error?.message || "Unable to read the product catalog." };

  const products = allProducts as Product[];
  const results: BulkSyncResult[] = [];

  for (const raw of products) {
    const issues = checkProductForMerchant(raw, store);
    if (hasBlockingIssues(issues)) {
      const reason = issues
        .filter((issue) => issue.severity === "error")
        .map((issue) => issue.message)
        .join(" ");

      await supabaseAdmin
        .from("products")
        .update({ google_sync_status: "error", google_sync_error: reason })
        .eq("id", raw.id)
        .eq("store_id", store.id);

      results.push({ productId: raw.id, name: raw.name, status: "skipped", error: reason });
      continue;
    }

    const outcome = await syncSingleProduct(store, raw);
    await sleep(BULK_SYNC_DELAY_MS);
    results.push({
      productId: raw.id,
      name: raw.name,
      status: outcome.success ? "synced" : "failed",
      error: outcome.error,
    });
  }

  revalidatePath("/dashboard/products");
  return { kind: "processed", results };
}

"use server";

import { z } from "zod";
import { CATALOG_PRODUCT_BATCH_SIZE, type BulkProductInput } from "@/lib/bulk-product-management";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { getCurrentStore } from "@/lib/get-current-store";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { slugify } from "@/lib/slug";
import { apexMpn, isValidMerchantGtin } from "@/lib/product-identifiers";
import { prepareProductSeo, saveProductSeo } from "@/lib/product-seo-store";
import {
  upsertGoogleProduct,
  getTranslationsByLocaleBatch,
  GoogleMerchantConfigError,
  GoogleMerchantValidationError,
} from "@/lib/google-merchant";
import { KARIV_EUR_LISTING_MESSAGE, karivListingPriceError } from "@/lib/kariv-listing-pricing.mjs";
import { checkProductForMerchant, checkStoreMerchantConfig, hasBlockingIssues } from "@/lib/merchant-rules";
import { MERCHANT_SYNC_BATCH_SIZE, type BulkSyncReport, type BulkSyncResult, type MerchantSyncInput } from "@/lib/merchant-sync-queue";
import { validate, validateId, ValidationError } from "@/lib/validation";
import { merchantApparelIssues, updateMerchantApparel, type MerchantApparelField } from "@/lib/merchant-apparel";
import { ok, toActionResult, type ActionResult } from "@/lib/action-result";
import { convertPriceForMarket, CurrencyConversionError } from "@/lib/market-pricing";
import { getStoreMarketPricing, isApexMerchantStore, isKarivMerchantStore, OLBORG_STORE_ID } from "@/lib/merchant-locales";
import { buildMerchantProductType } from "@/lib/merchant-product-type";
import { TranslationError } from "@/lib/translate";
import {
  prepareProductContentForSave,
  hasGermanSourceCopy,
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
  gtin: z.string().refine(value => isValidMerchantGtin(value), "Enter a valid manufacturer GTIN (8, 12, 13 or 14 digits).").nullable().optional(),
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

async function buildProductPayload(formData: FormData, storeId: string, defaultCurrency = "USD") {
  const name = (formData.get("name") as string)?.trim() ?? "";
  const rawSlug = (formData.get("slug") as string)?.trim();
  const referenceNumber = (formData.get("reference_number") as string)?.trim() || null;
  const explicitMpn = (formData.get("mpn") as string)?.trim() || null;
  const apex = isApexMerchantStore({ id: storeId });
  if (apex && explicitMpn && !apexMpn(explicitMpn)) {
    const message = "Enter the manufacturer's part number for the exact variant or leave the MPN blank.";
    throw new ValidationError(message, { mpn: message });
  }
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
    currency: (formData.get("currency") as string) || defaultCurrency,
    sku: (formData.get("sku") as string) || null,
    stock_quantity: Number(formData.get("stock_quantity") || 0),
    status: (formData.get("status") as ProductStatus) || "draft",
    condition: (formData.get("condition") as ProductCondition) || "new",
    brand: (formData.get("brand") as string) || null,
    mpn: apex ? explicitMpn : explicitMpn || referenceNumber,
    ...(formData.has("gtin") ? { gtin: String(formData.get("gtin")).trim() || null } : {}),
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
    const kariv = isKarivMerchantStore(store);
    const rawPayload = await buildProductPayload(formData, store.id, kariv ? "EUR" : "USD");
    const seo = formData.has("seo_settings") ? await prepareProductSeo(store.id, formData, rawPayload.images) : null;
    if (kariv) {
      rawPayload.currency = rawPayload.currency.toUpperCase();
      const issue = karivListingPriceError(rawPayload);
      if (issue) throw new ValidationError(issue, { currency: issue });
    }
    const prepared = await prepareProductContentForSave({
      store,
      declaredLocale: formData.get("content_language") as string | null,
      fields: productContentValues(rawPayload),
      editorForm: formData,
      categoryPath: await buildMerchantProductType(store.id, rawPayload.category_id),
    });
    const payload = { ...rawPayload, ...prepared.primary };

    const { data: product, error } = await supabaseAdmin
      .from("products")
      .insert({ ...payload, store_id: store.id })
      .select()
      .single();

    if (error) throw error;

    if (seo) await saveProductSeo(store.id, product.id, seo);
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
    const kariv = isKarivMerchantStore(store);
    const { data: existingProduct, error: lookupError } = await supabaseAdmin
      .from("products")
      .select("currency, price, sale_price, status, family_id, name, short_description, description, meta_title, meta_description, badge, google_title, google_description")
      .eq("id", productId)
      .eq("store_id", store.id)
      .maybeSingle();
    if (kariv && (lookupError || !existingProduct)) {
      throw lookupError ?? new Error("This listing could not be found in your store.");
    }
    const rawPayload = await buildProductPayload(formData, store.id, kariv ? existingProduct?.currency ?? "EUR" : "USD");
    const seo = formData.has("seo_settings") ? await prepareProductSeo(store.id, formData, rawPayload.images) : null;
    if (kariv && existingProduct) {
      rawPayload.currency = rawPayload.currency.toUpperCase();
      if (!formData.has("price")) rawPayload.price = existingProduct.price;
      if (!formData.has("sale_price")) rawPayload.sale_price = existingProduct.sale_price;
      if (!formData.has("status")) rawPayload.status = existingProduct.status;
      const issue = karivListingPriceError(rawPayload, existingProduct);
      if (issue) throw new ValidationError(issue, { currency: issue });
    }
    const prepared = await prepareProductContentForSave({
      store,
      declaredLocale: formData.get("content_language") as string | null,
      fields: productContentValues(rawPayload),
      editorForm: formData,
      categoryPath: await buildMerchantProductType(store.id, rawPayload.category_id),
    });
    const payload = { ...rawPayload, ...prepared.primary };

    const { data: product, error } = await supabaseAdmin
      .from("products")
      .update(payload)
      .eq("id", productId)
      .eq("store_id", store.id)
      .select()
      .single();

    if (error) throw error;

    if (seo) await saveProductSeo(store.id, product.id, seo);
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

const bulkCatalogActionSchema = z.object({
  productIds: z.array(z.string().uuid()).min(1, "Select at least one product.").max(CATALOG_PRODUCT_BATCH_SIZE),
  operation: z.enum(["active", "draft", "delete"]),
  familyId: z.string().uuid().optional(),
}).strict();

export async function manageCatalogProducts(input: BulkProductInput): Promise<ActionResult<{ affectedProducts: number }>> {
  try {
    const { operation, productIds, familyId } = validate(bulkCatalogActionSchema, input);
    const store = await getCurrentStore();
    const products = supabaseAdmin.from("products");
    if (operation === "active" && store.id === OLBORG_STORE_ID) {
      let selected = products.select("*").eq("store_id", store.id).in("id", productIds);
      if (familyId) selected = selected.eq("family_id", familyId);
      const { data, error } = await selected;
      if (error) throw error;
      const drafts = (data as Product[]).filter(product => product.status !== "active");
      if (drafts.some(hasGermanSourceCopy)) {
        throw new ValidationError("Open and save the German drafts with German as the writing language to create their Polish copy before activation.");
      }
      const translations = await getTranslationsByLocaleBatch(store, drafts, ["de"]);
      for (const product of drafts) {
        const german = translations.get(product.id)?.get("de");
        if (german && (!product.short_description || german.short_description)) continue;
        const result = await syncProductTranslations(store, product, { onlyMissing: true });
        if (result.failures.length) throw new ValidationError("German translation failed. Retry translation before activating " + product.name);
      }
      const checked = await getTranslationsByLocaleBatch(store, drafts, ["de"]);
      if (drafts.some(product => {
        const german = checked.get(product.id)?.get("de");
        return !german || (product.short_description && !german.short_description);
      })) throw new ValidationError("Complete the missing German translations before activating these products.");
    }
    if (operation === "active" && isKarivMerchantStore(store)) {
      let selected = products.select("currency, status").eq("store_id", store.id).in("id", productIds);
      if (familyId) selected = selected.eq("family_id", familyId);
      const { data, error } = await selected;
      if (error) throw error;
      if (data?.some(row => row.status !== "active" && row.currency?.trim().toUpperCase() !== "EUR")) {
        throw new ValidationError(KARIV_EUR_LISTING_MESSAGE, { currency: KARIV_EUR_LISTING_MESSAGE });
      }
    }
    const mutation = operation === "delete"
      ? products.delete({ count: "exact" })
      : products.update(operation === "active" ? { status: "active" } : {
          status: "draft",
          google_sync_status: "not_synced",
          google_product_id: null,
          google_sync_error: null,
        }, { count: "exact" });

    // Every batch is one atomic database statement. The authenticated store and
    // optional current family are part of the write, including on retries.
    let query = mutation.eq("store_id", store.id).in("id", [...new Set(productIds)]);
    if (familyId) query = query.eq("family_id", familyId);
    const { data, error, count } = await query.select("id");
    if (error) throw error;

    // Local demo mutations return all affected rows without a Content-Range header.
    const affectedProducts = count ?? data?.length ?? 0;
    revalidatePath("/dashboard/products");
    revalidatePath("/dashboard/product-families");
    if (familyId) revalidatePath(`/dashboard/product-families/${familyId}`);
    else revalidatePath("/dashboard/product-families/[id]", "page");
    return ok({ affectedProducts });
  } catch (err) {
    return toActionResult(err);
  }
}

type SyncOutcome = { success: boolean; error?: string };
export type { BulkSyncReport, BulkSyncResult } from "@/lib/merchant-sync-queue";

const KARIV_SYNC_MESSAGE =
  "Use Product sync under Market > Google Merchant Center for Kariv. Review the scheduled XML feed separately under XML Feed URLs.";

const merchantBatchSchema = z.object({
  productIds: z.array(z.string().uuid()).min(1).max(MERCHANT_SYNC_BATCH_SIZE),
  familyId: z.string().uuid().optional(),
}).strict();

async function syncSingleProduct(
  store: Store, product: Product, familyId: string | undefined, signal: AbortSignal,
): Promise<BulkSyncResult> {
  const row = { productId: product.id, name: product.name || "Untitled product" };
  let status: BulkSyncResult["status"];
  let error: string | undefined;
  let googleId: string | undefined;
  try {
    const issues = checkProductForMerchant(product, store);
    if (hasBlockingIssues(issues)) {
      status = "skipped";
      error = issues.filter(issue => issue.severity === "error").map(issue => issue.message).join(" ");
    } else {
      const productType = await buildMerchantProductType(store.id, product.category_id);
      const result = await upsertGoogleProduct(store, product, productType, signal);
      googleId = result.name;
      status = "synced";
    }
  } catch (err) {
    // A shared credential/configuration error won't improve on the next item.
    if (err instanceof GoogleMerchantConfigError) throw err;
    status = "failed";
    error = signal.aborted ? "Google did not confirm all markets in time. Retry this product."
      : err instanceof GoogleMerchantValidationError ? err.message
      : err instanceof Error ? "Google Merchant sync failed: " + err.message
      : "Could not prepare this product for Google. Please retry.";
  }

  try {
    let update = supabaseAdmin.from("products")
      .update(status === "synced"
        ? { google_sync_status: "synced", google_product_id: googleId, google_sync_error: null }
        : { google_sync_status: "error", google_sync_error: error })
      .eq("store_id", store.id).eq("id", product.id);
    if (familyId) update = update.eq("family_id", familyId);
    // Don't apply an old result to a product edited while Google was responding.
    if (product.updated_at) update = update.eq("updated_at", product.updated_at);
    const saved = await update.select("id").maybeSingle();
    if (saved.error || !saved.data) throw new Error("Status not saved");
  } catch {
    return { ...row, status: "failed", error: status === "synced"
      ? "Google accepted the submission, but the dashboard could not save its status. Review the product before retrying."
      : (error || "Submission failed.") + " The dashboard could not save this status." };
  }

  return { ...row, status, error };
}

// A single bounded part of Sync All or Manage selected. The browser advances
// by confirmed IDs only and refreshes the catalog once, not on every request.
export async function syncAllProductsToGoogle(input?: MerchantSyncInput): Promise<BulkSyncReport> {
  const results: BulkSyncResult[] = [];
  const fail = (error: string): BulkSyncReport => ({ kind: "processed", results, error });
  try {
    const store = await getCurrentStore();
    if (isKarivMerchantStore(store)) return fail(KARIV_SYNC_MESSAGE);
    if (isApexMerchantStore(store)) return fail("Use the scheduled XML feed under Market > XML Feed URLs for Apex Relay.");
    const parsed = merchantBatchSchema.safeParse(input);
    if (!parsed.success) return fail("Invalid sync group. Select products from the current catalog.");
    const config = checkStoreMerchantConfig(store);
    if (hasBlockingIssues(config)) return fail(config.map(issue => issue.message).join(" "));

    const { familyId } = parsed.data;
    const ids = [...new Set(parsed.data.productIds)];
    const started = Date.now();
    const signal = AbortSignal.timeout(20_000);
    let query = supabaseAdmin.from("products").select("*").eq("store_id", store.id).in("id", ids);
    if (familyId) query = query.eq("family_id", familyId);
    const { data, error } = await query;
    if (error || !data) return fail("Unable to read this product group. Please retry.");
    const products = new Map((data as Product[]).map(product => [product.id, product]));
    for (const id of ids) {
      // A slow product may consume most of the request window on its own.
      if (results.length && Date.now() - started >= 5_000) break;
      const product = products.get(id);
      if (!product) {
        results.push({ productId: id, name: "Unavailable product", status: "skipped",
          error: "This product is no longer in the selection." });
        continue;
      }
      const result = await syncSingleProduct(store, product, familyId, signal);
      results.push(result);
      if (signal.aborted && result.status === "failed") return fail("Google took too long to respond. Retry the remaining products.");
      // Keep pacing the shared Google account even across group boundaries.
      if (result.status !== "skipped") await new Promise(resolve => setTimeout(resolve, 150));
    }
    return { kind: "processed", results };
  } catch (err) {
    return fail(err instanceof GoogleMerchantConfigError ? err.message
      : "Sync was interrupted. Check your store connection and try again.");
  }
}

export async function syncProductToGoogle(productId: string): Promise<SyncOutcome> {
  const report = await syncAllProductsToGoogle({ productIds: [productId] });
  const result = report.results[0];
  if (result?.status === "synced") return { success: true };
  return { success: false, error: report.error || result?.error || "Could not sync this product." };
}

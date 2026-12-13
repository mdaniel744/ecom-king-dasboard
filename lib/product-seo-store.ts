import "server-only";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { hasProductSeo, productSeoSchema, type ProductSeo, type ProductSeoState } from "@/lib/product-seo";
import { validate, ValidationError } from "@/lib/validation";

const setupMessage = "To enable product tags and advanced SEO, run scripts/setup-product-seo-media.sql in Supabase.";

export function missingSeoTable(error: { code: string }) {
  return error.code === "42P01" || error.code === "PGRST205";
}

export async function getProductSeo(storeId: string, productId?: string): Promise<ProductSeoState> {
  const query = supabaseAdmin.from("product_seo").select(productId ? "settings" : "product_id").eq("store_id", storeId);
  const { data, error } = await (productId ? query.eq("product_id", productId) : query.limit(1)).maybeSingle();
  if (error) return { settings: null, error: missingSeoTable(error) ? setupMessage : "Could not load advanced SEO. Reload before editing these fields." };
  if (!productId || !data || !("settings" in data)) return { settings: null, error: null };
  const result = productSeoSchema.safeParse(data.settings);
  if (!result.success) return { settings: null, error: "Saved SEO settings need review. Other fields can still be edited." };
  return { settings: result.data, error: null };
}

export function parseProductSeo(value: unknown, images: string[]): ProductSeo {
  let raw = value;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); }
    catch { throw new ValidationError("Invalid product SEO settings."); }
  }
  const seo = validate(productSeoSchema, raw);
  if (seo.social_image && (!images.includes(seo.social_image) || !/^(https?:\/\/|\/(?!\/))/i.test(seo.social_image))) {
    throw new ValidationError("Choose a sharing image from this product’s media.");
  }
  return seo;
}

// Check the optional table before writing any product, including on older installations.
export async function prepareProductSeo(storeId: string, form: FormData, images: string[]) {
  const seo = parseProductSeo(form.get("seo_settings"), images);
  const { error } = await getProductSeo(storeId);
  if (error) throw new ValidationError(error);
  return seo;
}

export async function saveProductSeo(storeId: string, productId: string, settings: ProductSeo) {
  const table = supabaseAdmin.from("product_seo");
  const { error } = hasProductSeo(settings)
    ? await table.upsert({ store_id: storeId, product_id: productId, settings }, { onConflict: "store_id,product_id" })
    : await table.delete().eq("store_id", storeId).eq("product_id", productId);
  if (error) throw new ValidationError("Product saved, but advanced SEO was not saved. Reopen this product and retry the SEO changes.");
}

import "server-only";
import { supabaseAdmin } from "@/lib/supabase-admin";

/** Keep Google's free-text productType and the catalog-writing category context aligned. */
export async function buildMerchantProductType(storeId: string, categoryId: string | null): Promise<string | null> {
  if (!categoryId) return null;

  const category = await supabaseAdmin.from("categories").select("name, parent_id")
    .eq("store_id", storeId).eq("id", categoryId).maybeSingle();
  if (category.error) throw category.error;
  if (!category.data) return null;
  if (!category.data.parent_id) return category.data.name;

  const parent = await supabaseAdmin.from("categories").select("name")
    .eq("store_id", storeId).eq("id", category.data.parent_id).maybeSingle();
  if (parent.error) throw parent.error;
  return parent.data ? `${parent.data.name} > ${category.data.name}` : category.data.name;
}

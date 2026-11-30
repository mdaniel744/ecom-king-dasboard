import "server-only";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { checkProductForMerchant } from "@/lib/merchant-rules";
import type { Product, ProductFamily, Store } from "@/lib/types";

type CatalogTables = { products: Product; product_families: ProductFamily };

// PostgREST can cap a response below the requested page size. Advancing by
// the last primary key keeps every selected record addressable across pages.
export async function readCatalogRows<Table extends keyof CatalogTables, Column extends keyof CatalogTables[Table] & string>(
  table: Table, storeId: string, columns: "*" | readonly ["id", ...Column[]], familyId?: string
): Promise<Pick<CatalogTables[Table], "id" | Column>[]> {
  type Row = Pick<CatalogTables[Table], "id" | Column>;
  const rows: Row[] = [];
  const projection = columns === "*" ? "*" : columns.join(",");
  let after: string | null = null;
  for (;;) {
    let query = supabaseAdmin.from(table).select(projection).eq("store_id", storeId);
    if (familyId) query = query.eq("family_id", familyId);
    if (after) query = query.gt("id", after);
    const { data, error } = await query.order("id").limit(500);
    if (error || !data) throw new Error(`Could not load ${table}: ${error?.message ?? "missing response"}`);
    if (!data.length) return rows;
    const page = data as unknown as Row[];
    rows.push(...page);
    after = page[page.length - 1].id;
  }
}

type CatalogListRow = Parameters<typeof checkProductForMerchant>[0] & Pick<Product,
  "id" | "sku" | "family_id" | "created_at" | "image_alts" | "google_sync_status" | "google_sync_error"
>;

export function summarizeCatalogProduct(product: CatalogListRow, store: Store) {
  return {
    id: product.id, name: product.name, sku: product.sku, family_id: product.family_id,
    created_at: product.created_at, price: product.price, currency: product.currency,
    stock_quantity: product.stock_quantity, status: product.status,
    images: product.images?.slice(0, 1) ?? [], image_alts: product.image_alts?.slice(0, 1) ?? [],
    google_sync_status: product.google_sync_status, google_sync_error: product.google_sync_error,
    readinessIssues: checkProductForMerchant(product, store),
  };
}

export type CatalogProduct = ReturnType<typeof summarizeCatalogProduct>;
export type CatalogFamily = Pick<ProductFamily, "id" | "name" | "created_at" | "status">;

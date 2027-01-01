import Link from "next/link";
import { Button } from "@/components/ui/button";
import { getCurrentStore } from "@/lib/get-current-store";
import { readCatalogRows, summarizeCatalogProduct, type CatalogProduct } from "@/lib/catalog-queries";
import { BulkSyncButton, MerchantSyncProvider } from "@/app/dashboard/products/bulk-sync-button";
import { StoreReadinessBanner } from "@/app/dashboard/products/store-readiness-banner";
import { AddProductMenu } from "@/app/dashboard/products/add-product-menu";
import { ProductTransferMenu } from "@/app/dashboard/products/product-transfer-menu";
import { AllProductsTable, type CatalogEntry } from "@/app/dashboard/products/all-products-table";
import { checkStoreMerchantConfig } from "@/lib/merchant-rules";
import { isApexMerchantStore, isKarivMerchantStore } from "@/lib/merchant-locales";
import {
  parseProductPage,
  parseProductPageSize,
  type ProductListQueryValue,
} from "@/lib/product-list-pagination";

export default async function ProductsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, ProductListQueryValue>>;
}) {
  const query = await searchParams;
  const initialPage = parseProductPage(query.page);
  const initialPageSize = parseProductPageSize(query.pageSize);
  const store = await getCurrentStore();
  const [products, familyList] = await Promise.all([
    readCatalogRows("products", store.id, [
      "id", "name", "sku", "family_id", "created_at", "price", "currency", "stock_quantity", "status",
      "images", "image_alts", "google_sync_status", "google_sync_error", "description", "attributes",
      "mpn", "reference_number", "gtin", "brand",
    ]),
    readCatalogRows("product_families", store.id, ["id", "name", "status", "created_at"]),
  ]);

  const productList = products.map((product) => summarizeCatalogProduct(product, store));
  productList.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const familyIds = new Set(familyList.map((family) => family.id));
  const variantsByFamily = new Map<string, CatalogProduct[]>();

  for (const product of productList) {
    if (!product.family_id || !familyIds.has(product.family_id)) continue;
    const variants = variantsByFamily.get(product.family_id) ?? [];
    variants.push(product);
    variantsByFamily.set(product.family_id, variants);
  }

  const entries: CatalogEntry[] = [
    ...familyList.map((family): CatalogEntry => {
      const variants = variantsByFamily.get(family.id) ?? [];
      const representative = variants[0] ?? null;
      return {
        kind: "family",
        family,
        representative,
        variants,
        createdAt: representative?.created_at ?? family.created_at,
      };
    }),
    ...productList
      .filter((product) => !product.family_id || !familyIds.has(product.family_id))
      .map((product): CatalogEntry => ({
        kind: "product",
        product,
        createdAt: product.created_at,
      })),
  ].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const storeIssues = checkStoreMerchantConfig(store);
  const apex = isApexMerchantStore(store);
  const usesXmlFeed = apex || isKarivMerchantStore(store);

  return (
    <MerchantSyncProvider key={store.id} mode={usesXmlFeed ? "feed" : storeIssues.length ? "setup" : "api"}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">All Products</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Select products to {usesXmlFeed ? "" : "sync to Google, "}change their status or delete them. A family checkbox selects all
            its variations. Expand the family to choose individual ones.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {usesXmlFeed ? (
            <Button variant="outline" asChild>
              {apex
                ? <Link href="/dashboard/market/xml-feed-urls">Google XML feed</Link>
                : <Link href="/dashboard/market/google-merchant-center#product-sync">Google product sync</Link>}
            </Button>
          ) : (
            <BulkSyncButton productIds={productList.map(product => product.id)} />
          )}
          <ProductTransferMenu />
          <AddProductMenu />
        </div>
      </div>

      <div className="mt-6">
        <StoreReadinessBanner issues={storeIssues} />
      </div>

      <AllProductsTable
        key={store.id}
        entries={entries}
        showApiStatus={!usesXmlFeed}
        initialPage={initialPage}
        initialPageSize={initialPageSize}
      />
    </MerchantSyncProvider>
  );
}

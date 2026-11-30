"use client";

import { useMemo } from "react";
import { ImageIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { BulkProductControls, SelectionCheckbox, useBulkProductManagement } from "@/app/dashboard/products/bulk-product-controls";
import { FamilyVariantActions } from "@/app/dashboard/product-families/[id]/family-variant-actions";
import type { Product } from "@/lib/types";

function formatPrice(product: Product) {
  if (product.price == null) return "Price not set";
  try {
    return new Intl.NumberFormat("en", {
      style: "currency",
      currency: product.currency || "USD",
    }).format(product.price);
  } catch {
    return `${product.price} ${product.currency || "USD"}`;
  }
}

function missingDetails(product: Product) {
  const missing: string[] = [];
  if (product.price == null || product.price <= 0) missing.push("price");
  if (!product.images?.length) missing.push("images");
  if (!product.description?.trim()) missing.push("description");
  if (!product.sku?.trim()) missing.push("SKU");
  return missing;
}

export function FamilyVariantList({
  familyId,
  products,
}: {
  familyId: string;
  products: Product[];
}) {
  const productIds = useMemo(() => products.map((product) => product.id), [products]);
  const selection = useBulkProductManagement(productIds, familyId);

  return (
    <div className="mt-4 overflow-hidden rounded-xl border bg-card">
      <div className="flex flex-wrap items-center gap-3 border-b bg-muted/20 px-4 py-3">
        <BulkProductControls selection={selection} pageIds={productIds} allIds={productIds} />
      </div>

      {products.map((product) => {
        const missing = missingDetails(product);
        const selected = selection.selectedIds.has(product.id);
        return (
          <div
            key={product.id}
            className={`flex flex-col gap-4 border-b p-4 last:border-b-0 lg:flex-row lg:items-center ${
              selected ? "bg-primary/[0.04]" : ""
            }`}
          >
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <SelectionCheckbox ids={[product.id]} selection={selection} label={`Select ${product.name}`} />
              <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted/30">
                {product.images?.[0] ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={product.images[0]}
                    alt={product.image_alts?.[0] || ""}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <ImageIcon className="h-5 w-5 text-muted-foreground" />
                )}
              </div>

              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-semibold leading-snug">{product.name}</h3>
                  <Badge variant={product.status === "active" ? "default" : "secondary"}>
                    {product.status}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {product.sku ? `SKU: ${product.sku}` : "SKU not set"}
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {Object.entries(product.attributes ?? {}).map(([attribute, value]) => (
                    <Badge key={attribute} variant="outline" className="font-normal">
                      {attribute}: {value}
                    </Badge>
                  ))}
                </div>
              </div>
            </div>

            <dl className="grid shrink-0 grid-cols-2 gap-x-6 gap-y-2 text-sm lg:min-w-[260px]">
              <div>
                <dt className="text-xs text-muted-foreground">Price</dt>
                <dd className="font-medium">{formatPrice(product)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Stock</dt>
                <dd className="font-medium">{product.stock_quantity ?? 0}</dd>
              </div>
              <div className="col-span-2 text-xs">
                {missing.length === 0 ? (
                  <p className="font-medium text-emerald-700">Core product details complete</p>
                ) : (
                  <p className="text-amber-700">
                    <span className="font-medium">Needs product details:</span> {missing.join(", ")}
                  </p>
                )}
              </div>
            </dl>

            <FamilyVariantActions
              productId={product.id}
              productName={product.name}
              currentFamilyId={familyId}
            />
          </div>
        );
      })}
    </div>
  );
}

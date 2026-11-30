"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ImageIcon,
  Layers3,
  Pencil,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DeleteProductButton } from "@/app/dashboard/products/delete-product-button";
import { GoogleStatusBadge } from "@/app/dashboard/products/google-status-badge";
import { ReadinessBadge } from "@/app/dashboard/products/readiness-badge";
import { SyncGoogleButton } from "@/app/dashboard/products/sync-google-button";
import { BulkProductControls, SelectionCheckbox, useBulkProductManagement } from "./bulk-product-controls";
import type { CatalogProduct, CatalogFamily } from "@/lib/catalog-queries";
import {
  PRODUCT_PAGE_SIZE_OPTIONS,
  parseProductPageSize,
  productsListHref,
  type ProductPageSize,
} from "@/lib/product-list-pagination";

export type CatalogEntry =
  | {
      kind: "family";
      family: CatalogFamily;
      representative: CatalogProduct | null;
      variants: CatalogProduct[];
      createdAt: string;
    }
  | {
      kind: "product";
      product: CatalogProduct;
      createdAt: string;
    };

function productIdsFromEntries(entries: CatalogEntry[]) {
  return entries.flatMap((entry) => entry.kind === "family"
    ? entry.variants.map((product) => product.id)
    : [entry.product.id]);
}

function formatPrice(product: CatalogProduct | null) {
  if (!product || product.price == null) return "—";

  try {
    return new Intl.NumberFormat("en", {
      style: "currency",
      currency: product.currency || "USD",
    }).format(product.price);
  } catch {
    return `${product.currency || "USD"} ${product.price}`;
  }
}

function familyGoogleStatus(variants: CatalogProduct[]): CatalogProduct["google_sync_status"] {
  if (variants.some((product) => product.google_sync_status === "error")) return "error";
  if (variants.length > 0 && variants.every((product) => product.google_sync_status === "synced")) {
    return "synced";
  }
  if (variants.some((product) => product.google_sync_status === "pending")) return "pending";
  return "not_synced";
}

export function AllProductsTable({
  entries,
  showApiStatus,
  initialPage,
  initialPageSize,
}: {
  entries: CatalogEntry[];
  showApiStatus: boolean;
  initialPage: number;
  initialPageSize: ProductPageSize;
}) {
  const tableTopRef = useRef<HTMLDivElement>(null);
  const [expandedFamilies, setExpandedFamilies] = useState<Set<string>>(new Set());
  const [pageSize, setPageSize] = useState<ProductPageSize>(initialPageSize);
  const [currentPage, setCurrentPage] = useState(initialPage);
  const allProductIds = useMemo(() => productIdsFromEntries(entries), [entries]);
  const selection = useBulkProductManagement(allProductIds);
  const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
  const displayedPage = Math.min(currentPage, totalPages);
  const pageStart = (displayedPage - 1) * pageSize;
  const pageEnd = Math.min(pageStart + pageSize, entries.length);
  const visibleEntries = useMemo(
    () => entries.slice(pageStart, pageEnd),
    [entries, pageEnd, pageStart]
  );

  const visibleProductIds = useMemo(() => productIdsFromEntries(visibleEntries), [visibleEntries]);

  useEffect(() => {
    if (currentPage <= totalPages) return;
    setCurrentPage(totalPages);
    window.history.replaceState(
      null,
      "",
      productsListHref(totalPages, pageSize)
    );
  }, [currentPage, pageSize, totalPages]);

  function goToPage(page: number) {
    const nextPage = Math.min(Math.max(page, 1), totalPages);
    setCurrentPage(nextPage);
    window.history.replaceState(
      null,
      "",
      productsListHref(nextPage, pageSize)
    );
    window.requestAnimationFrame(() => {
      tableTopRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function toggleFamily(id: string) {
    setExpandedFamilies((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function renderProductRow(product: CatalogProduct, isVariation = false) {
    return (
      <TableRow key={product.id} className={selection.selectedIds.has(product.id) ? "bg-primary/[0.04]" : undefined}>
        <TableCell>
          <SelectionCheckbox ids={[product.id]} selection={selection} label={`Select ${product.name}`} />
        </TableCell>
        <TableCell className="font-medium">
          <div className={`flex min-w-[250px] items-center gap-3 ${isVariation ? "pl-5" : ""}`}>
            <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted/30">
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
              <p className="line-clamp-1">{product.name}</p>
              <p className="mt-1 text-xs font-normal text-muted-foreground">
                {isVariation ? product.sku || "Product variation" : "Standalone product"}
              </p>
            </div>
          </div>
        </TableCell>
        <TableCell>{formatPrice(product)}</TableCell>
        <TableCell className="hidden sm:table-cell">{product.stock_quantity}</TableCell>
        <TableCell>
          <Badge variant={product.status === "active" ? "default" : "secondary"}>
            {product.status}
          </Badge>
        </TableCell>
        {showApiStatus && (
          <TableCell className="hidden md:table-cell">
            <GoogleStatusBadge
              status={product.google_sync_status}
              error={product.google_sync_error}
            />
          </TableCell>
        )}
        <TableCell className="hidden md:table-cell">
          <ReadinessBadge issues={product.readinessIssues} />
        </TableCell>
        <TableCell className="text-right">
          <div className="flex justify-end gap-2">
            <Button asChild variant="ghost" size="icon">
              <Link
                href={`/dashboard/products/${product.id}/edit?returnPage=${displayedPage}&returnPageSize=${pageSize}`}
                aria-label={`Edit ${product.name}`}
              >
                <Pencil className="h-4 w-4" />
              </Link>
            </Button>
            {showApiStatus && <SyncGoogleButton productId={product.id} />}
            <DeleteProductButton productId={product.id} />
          </div>
        </TableCell>
      </TableRow>
    );
  }

  return (
    <div ref={tableTopRef} className="scroll-mt-6 overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex flex-wrap items-center gap-3 border-b bg-muted/20 px-4 py-3">
        <BulkProductControls selection={selection} pageIds={visibleProductIds}
          allIds={allProductIds} paginated={totalPages > 1} />

        <div className="ml-auto flex items-center gap-2 text-sm">
          <span className="whitespace-nowrap text-muted-foreground">Rows per page</span>
          <Select
            value={String(pageSize)}
            onValueChange={(value) => {
              const nextPageSize = parseProductPageSize(value);
              setPageSize(nextPageSize);
              setCurrentPage(1);
              window.history.replaceState(
                null,
                "",
                productsListHref(1, nextPageSize)
              );
            }}
          >
            <SelectTrigger className="h-8 w-[82px]" aria-label="Rows per page">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {PRODUCT_PAGE_SIZE_OPTIONS.map((size) => (
                <SelectItem key={size} value={String(size)}>
                  {size}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <span className="sr-only">Select</span>
              </TableHead>
              <TableHead>Name</TableHead>
              <TableHead>Price</TableHead>
              <TableHead className="hidden sm:table-cell">Stock</TableHead>
              <TableHead>Status</TableHead>
              {showApiStatus && <TableHead className="hidden md:table-cell">Google</TableHead>}
              <TableHead className="hidden md:table-cell">Merchant Readiness</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.length === 0 && (
              <TableRow>
                <TableCell colSpan={showApiStatus ? 8 : 7} className="py-10 text-center text-muted-foreground">
                  No products yet — create your first one.
                </TableCell>
              </TableRow>
            )}

            {visibleEntries.map((entry) => {
              if (entry.kind === "family") {
                const { family, representative, variants } = entry;
                const ids = variants.map((product) => product.id);
                const expanded = expandedFamilies.has(family.id);
                const status = variants.every((product) => product.status === representative?.status)
                  ? representative?.status : "Mixed";
                const googleStatus = familyGoogleStatus(variants);
                const googleError =
                  variants.find((product) => product.google_sync_status === "error")
                    ?.google_sync_error ?? null;

                return (
                  <Fragment key={family.id}>
                    <TableRow className="bg-primary/[0.025]">
                      <TableCell>
                        <SelectionCheckbox ids={ids} selection={selection}
                          label={`Select all ${ids.length} variations of ${family.name}`} />
                      </TableCell>
                      <TableCell className="font-medium">
                        <div className="flex min-w-[250px] items-center gap-3">
                          <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-background">
                            {representative?.images?.[0] ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={representative.images[0]}
                                alt={representative.image_alts?.[0] || ""}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <ImageIcon className="h-5 w-5 text-muted-foreground" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <Link
                                href={`/dashboard/product-families/${family.id}`}
                                className="line-clamp-1 hover:text-primary hover:underline"
                              >
                                {representative?.name || family.name}
                              </Link>
                              <Badge variant="outline" className="gap-1 border-primary/30 text-primary">
                                <Layers3 className="h-3 w-3" />
                                Product family
                              </Badge>
                            </div>
                            <p className="mt-1 text-xs font-normal text-muted-foreground">
                              {family.name} · {variants.length} variation
                              {variants.length === 1 ? "" : "s"}
                            </p>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>{formatPrice(representative)}</TableCell>
                      <TableCell className="hidden sm:table-cell">
                        {representative?.stock_quantity ?? "—"}
                      </TableCell>
                      <TableCell>
                        {status ? (
                          <Badge variant={status === "active" ? "default" : "secondary"}>
                            {status}
                          </Badge>
                        ) : (
                          <Badge variant="secondary">empty family</Badge>
                        )}
                      </TableCell>
                      {showApiStatus && (
                        <TableCell className="hidden md:table-cell">
                          <GoogleStatusBadge status={googleStatus} error={googleError} />
                        </TableCell>
                      )}
                      <TableCell className="hidden md:table-cell">
                        {representative ? (
                          <ReadinessBadge issues={representative.readinessIssues} />
                        ) : (
                          <Badge variant="outline">Add variations</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {variants.length > 0 && (
                          <Button variant="outline" size="sm" type="button" aria-expanded={expanded}
                            aria-label={`${expanded ? "Hide" : "Show"} variations of ${family.name}`}
                            onClick={() => toggleFamily(family.id)}>
                            <ChevronDown className={`mr-1 h-4 w-4 ${expanded ? "rotate-180" : ""}`} />
                            {expanded ? "Hide" : "Show"} variations
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                    {expanded && variants.map((product) => renderProductRow(product, true))}
                  </Fragment>
                );
              }

              return renderProductRow(entry.product);
            })}
          </TableBody>
        </Table>
      </div>

      {entries.length > 0 && (
        <div className="flex flex-col gap-3 border-t bg-muted/10 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
          <p className="text-muted-foreground">
            Showing <span className="font-medium text-foreground">{pageStart + 1}</span>–
            <span className="font-medium text-foreground">{pageEnd}</span> of{" "}
            <span className="font-medium text-foreground">{entries.length}</span> catalog entries
          </p>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => goToPage(displayedPage - 1)}
              disabled={displayedPage === 1}
            >
              <ChevronLeft className="mr-1 h-4 w-4" />
              Previous
            </Button>
            <span className="min-w-24 text-center text-muted-foreground">
              Page <span className="font-medium text-foreground">{displayedPage}</span> of{" "}
              <span className="font-medium text-foreground">{totalPages}</span>
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => goToPage(displayedPage + 1)}
              disabled={displayedPage === totalPages}
            >
              Next
              <ChevronRight className="ml-1 h-4 w-4" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

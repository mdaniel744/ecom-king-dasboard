"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, ChevronDown, FilePenLine, RefreshCw, Trash2 } from "lucide-react";
import { useMerchantSync } from "./bulk-sync-button";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { manageCatalogProducts } from "@/app/dashboard/products/actions";
import { manageProductSelection, type BulkProductOperation } from "@/lib/bulk-product-management";

export function useBulkProductManagement(productIds: string[], familyId?: string) {
  const router = useRouter();
  const sync = useMerchantSync();
  const [selection, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [isPending, startTransition] = useTransition();
  const busy = useRef(false);

  // Never submit a stale ID, even on the first render after a catalog refresh.
  const available = useMemo(() => new Set(productIds), [productIds]);
  const selectedIds = useMemo(() => new Set([...selection].filter(id => available.has(id))),
    [selection, available]);

  function select(ids: string[], checked: boolean) {
    if (busy.current) return;
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function run(operation: BulkProductOperation) {
    const ids = [...selectedIds];
    if (!ids.length || busy.current) return;
    const noun = ids.length === 1 ? "product" : "products";
    if (operation === "delete" &&
        !window.confirm(`Permanently delete ${ids.length} selected ${noun}? This cannot be undone.`)) return;

    busy.current = true;
    startTransition(async () => {
      try {
        const result = await manageProductSelection(ids, operation,
          (input) => manageCatalogProducts({ ...input, familyId }));
        setSelectedIds(new Set(result.remainingIds));
        const count = result.affectedProducts;
        const description = { active: "set to active", draft: "set to draft", delete: "permanently deleted" }[operation];
        const summary = `${count} ${count === 1 ? "product" : "products"} ${description}.`;
        if (result.error) {
          toast.error(`Confirmed updates for ${count} of ${ids.length} selected ${noun}. ${result.remainingIds.length} selected for retry. ${result.error}`);
        } else if (count < ids.length) {
          toast.info(`${summary} ${ids.length - count} no longer available in this selection.`);
        } else {
          toast.success(summary);
        }
      } finally {
        busy.current = false;
        router.refresh();
      }
    });
  }
  return { selectedIds, select, run, isPending: isPending || !!sync?.running, sync };
}

export function SelectionCheckbox({ ids, selection, label }: {
  ids: string[];
  selection: ReturnType<typeof useBulkProductManagement>;
  label: string;
}) {
  const selectedCount = ids.filter((id) => selection.selectedIds.has(id)).length;
  const partial = selectedCount > 0 && selectedCount < ids.length;
  return (
    <input
      type="checkbox"
      ref={(input) => { if (input) input.indeterminate = partial; }}
      checked={ids.length > 0 && selectedCount === ids.length}
      disabled={!ids.length || selection.isPending}
      onChange={(event) => selection.select(ids, event.target.checked)}
      aria-label={label}
      className="h-4 w-4 shrink-0 rounded border-border accent-primary"
    />
  );
}

export function BulkProductControls({ selection, pageIds, allIds, paginated = false }: {
  selection: ReturnType<typeof useBulkProductManagement>;
  pageIds: string[];
  allIds: string[];
  paginated?: boolean;
}) {
  const { selectedIds, isPending, run, sync } = selection;
  const scope = paginated ? "Select page" : "Select all";
  const pageSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id));

  return (
    <>
      <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
        <SelectionCheckbox ids={pageIds} selection={selection}
          label={paginated ? "Select all products on this page" : "Select all products"} />
        {scope}
      </label>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" size="sm" disabled={!selectedIds.size || isPending}>
            {sync?.running ? "Syncing…" : isPending ? "Updating…" : "Manage selected"}
            <ChevronDown className="ml-1.5 h-3.5 w-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56">
          {sync && (
            <DropdownMenuItem disabled={sync.disabled || isPending} onSelect={() => sync.start([...selectedIds])}>
              <RefreshCw /> Sync to Google Merchant
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => run("active")}><CheckCircle2 /> Make active</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => run("draft")}><FilePenLine /> Move to draft</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-destructive focus:bg-destructive/10 focus:text-destructive"
            onSelect={() => run("delete")}><Trash2 /> Delete permanently</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <span role="status" className="text-xs text-muted-foreground">{selectedIds.size} selected</span>
      {paginated && pageSelected && selectedIds.size < allIds.length && (
        <Button type="button" size="sm" variant="link" disabled={isPending}
          onClick={() => selection.select(allIds, true)}>
          Select all {allIds.length.toLocaleString()} products
        </Button>
      )}
      {selectedIds.size > 0 && (
        <Button type="button" size="sm" variant="ghost" disabled={isPending}
          onClick={() => selection.select([...selectedIds], false)}>Clear selection</Button>
      )}
    </>
  );
}

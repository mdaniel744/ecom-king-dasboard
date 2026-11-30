"use client";

import { useState, useTransition } from "react";
import { CheckCircle2, AlertCircle, MinusCircle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { syncAllProductsToGoogle, type BulkSyncReport } from "@/app/dashboard/products/actions";

export function BulkSyncButton({ disabled }: { disabled?: boolean }) {
  const [isPending, startTransition] = useTransition();
  const [report, setReport] = useState<BulkSyncReport | null>(null);
  const results = report?.kind === "processed" ? report.results : null;

  return (
    <>
      <Button
        variant="outline"
        disabled={disabled || isPending}
        title={disabled ? "Finish store setup in Settings before bulk syncing" : undefined}
        onClick={() => {
          startTransition(async () => {
            const outcome = await syncAllProductsToGoogle();
            setReport(outcome);
          });
        }}
      >
        <RefreshCw className={`mr-2 h-4 w-4 ${isPending ? "animate-spin" : ""}`} />
        {isPending ? "Syncing…" : (
          <><span className="sm:hidden">Sync</span><span className="hidden sm:inline">Sync All to Google</span></>
        )}
      </Button>

      <Dialog open={report !== null} onOpenChange={(open) => !open && setReport(null)}>
        <DialogContent className="max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Bulk Sync Results</DialogTitle>
          </DialogHeader>
          {report?.error && <p role="alert" className="text-sm text-destructive">{report.error}</p>}
          {report?.kind === "queued" && (
            <p className="text-sm">
              {report.queued} listings scheduled for reconciliation. The Merchant worker submits eligible watches
              and withdraws listings that no longer qualify.
            </p>
          )}
          <ul className="space-y-2">
            {results?.map((r) => (
              <li key={r.productId} className="flex items-start gap-2 text-sm">
                {r.status === "synced" ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600" />
                ) : r.status === "skipped" ? (
                  <MinusCircle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                )}
                <div>
                  <span className="font-medium">{r.name}</span>
                  {r.status === "synced" ? (
                    <span className="text-muted-foreground"> — synced</span>
                  ) : (
                    <p className="text-muted-foreground">{r.error}</p>
                  )}
                </div>
              </li>
            ))}
            {results?.length === 0 && !report?.error && (
              <li className="text-sm text-muted-foreground">No products to sync.</li>
            )}
          </ul>
        </DialogContent>
      </Dialog>
    </>
  );
}

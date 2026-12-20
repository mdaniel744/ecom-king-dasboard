"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { syncAllProductsToGoogle } from "./actions";
import { initialProgress, syncMerchantSelection, type SyncProgress } from "@/lib/merchant-sync-queue";

type SyncControls = {
  disabled: boolean;
  running: boolean;
  start: (ids: string[]) => void;
};

const MerchantSync = createContext<SyncControls | null>(null);
export const useMerchantSync = () => useContext(MerchantSync);

type Report = SyncProgress & { error?: string; retryIds?: string[] };

export function MerchantSyncProvider({ children, mode, familyId }: {
  children: ReactNode;
  mode: "feed" | "setup" | "api";
  familyId?: string;
}) {
  const router = useRouter();
  const current = useRef<AbortController | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [open, setOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const running = report !== null && !report.retryIds;
  const processed = report ? report.synced + report.failed + report.skipped : 0;

  useEffect(() => () => {
    current.current?.abort();
    current.current = null;
  }, []);

  const start = useCallback(async (ids: string[]) => {
    if (!ids.length || current.current || mode !== "api") return;
    const job = new AbortController();
    current.current = job;
    setOpen(true);
    setStopping(false);
    setReport(initialProgress(new Set(ids).size));
    const outcome = await syncMerchantSelection(
      ids,
      productIds => syncAllProductsToGoogle({ productIds, familyId }),
      job.signal,
      progress => { if (current.current === job) setReport(progress); },
    );
    if (current.current !== job) return;
    current.current = null;
    setReport(previous => previous && { ...previous, ...outcome });
    // Server actions deliberately do not rebuild the entire catalog in each group.
    router.refresh();
  }, [familyId, mode, router]);

  // The progress count changes every group. Avoid redrawing the product table with it.
  const controls = useMemo(() => mode === "feed" ? null : { disabled: mode !== "api", running, start },
    [mode, running, start]);
  return (
    <MerchantSync.Provider value={controls}>
      {children}
      {report && (
        <>
          {!open && (
            <Button className="fixed bottom-5 right-5 z-40 shadow-lg" type="button" onClick={() => setOpen(true)}>
              {running ? "Syncing to Google" : "Google sync results"} · {processed}/{report.total}
            </Button>
          )}
          <Dialog open={open} onOpenChange={visible => {
            setOpen(visible);
            if (!visible && !running) setReport(null);
          }}>
            <DialogContent className="max-h-[85vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>Google Merchant Center</DialogTitle>
                <DialogDescription>
                  {running ? "Keep this page open. You can minimize this window."
                    : processed < report.total ? "Sync stopped before all products were confirmed."
                    : "Sync complete. Submission does not mean approval."}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-2">
                <p role="status" className="text-sm font-medium">{processed} of {report.total} products processed</p>
                <progress className="block h-2 w-full accent-primary" value={processed} max={report.total} aria-label="Google sync progress" />
                <div className="flex flex-wrap gap-x-4 text-sm">
                  <span className="text-emerald-700">{report.synced} submitted</span>
                  <span className="text-muted-foreground">{report.skipped} skipped</span>
                  <span className="text-destructive">{report.failed} failed</span>
                </div>
              </div>
              {report.error && <p role="alert" className="text-sm text-destructive">{report.error}</p>}
              {report.issues.length > 0 && (
                <div className="space-y-1">
                  <p className="text-sm font-medium">Needs attention{report.issues.length < report.failed + report.skipped ? " (first 100)" : ""}</p>
                  <ul className="max-h-56 divide-y overflow-auto text-sm">
                    {report.issues.map(item => (
                      <li key={item.productId} className="break-words py-2">
                        <span className="font-medium">{item.name}</span> · {item.status}
                        <p className="text-muted-foreground">{item.error}</p>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                {running ? (
                  <>
                    <Button type="button" variant="outline" disabled={stopping} onClick={() => {
                      current.current?.abort();
                      setStopping(true);
                    }}>{stopping ? "Stopping…" : "Stop after group"}</Button>
                    <Button type="button" onClick={() => setOpen(false)}>Minimize</Button>
                  </>
                ) : (
                  <>
                    <Button type="button" variant="outline" onClick={() => setReport(null)}>Close</Button>
                    {!!report.retryIds?.length && (
                      <Button type="button" onClick={() => start(report.retryIds!)}>
                        Retry {report.retryIds.length} remaining
                      </Button>
                    )}
                  </>
                )}
              </div>
            </DialogContent>
          </Dialog>
        </>
      )}
    </MerchantSync.Provider>
  );
}

export function BulkSyncButton({ productIds }: { productIds: string[] }) {
  const sync = useMerchantSync();
  if (!sync) return null;
  return (
    <Button type="button" variant="outline" disabled={!productIds.length || sync.disabled || sync.running}
      title={sync.disabled ? "Complete your Google Merchant Center setup before syncing" : undefined}
      onClick={() => sync.start(productIds)}>
      <RefreshCw className={sync.running ? "mr-2 size-4 animate-spin" : "mr-2 size-4"} />
      {sync.running ? "Syncing…" : (
        <><span className="sm:hidden">Sync all</span><span className="hidden sm:inline">Sync All to Google</span></>
      )}
    </Button>
  );
}

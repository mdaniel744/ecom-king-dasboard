"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { initialProgress, syncMerchantSelection, type SyncProgress } from "@/lib/merchant-sync-queue";
import { reviewKarivProducts, syncKarivProducts, type KarivSyncReview } from "./sync-actions";

const labels: Record<string, string> = {
  account_unconfirmed: "Marketplace seller setup pending",
  checkout_unavailable: "Dealer checkout unavailable",
  age_group: "Age group missing",
  gender: "Gender missing",
  color: "Dial color missing",
  seller_identity: "Seller name needs verification",
  copy_review: "Description needs review",
  missing_german_title: "German title missing",
  missing_german_description: "German description missing",
  unavailable: "Out of stock or unavailable",
  other_seller: "Different dealer",
  ineligible_dealer: "Dealer approval missing",
  ambiguous_canonical: "Duplicate product page",
  non_eur: "Price must be in euros",
};

type Props = { storeId: string; account: string; source: string };

export function KarivProductSync({ storeId, account, source }: Props) {
  const [review, setReview] = useState<KarivSyncReview | null>(null);
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [remaining, setRemaining] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<"check" | "send" | null>(null);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  function sourceForm() {
    const form = new FormData();
    form.set("store_id", storeId);
    form.set("google_merchant_id", account);
    form.set("google_merchant_datasource_id", source);
    return form;
  }

  async function check() {
    setBusy("check");
    setError("");
    setReview(null);
    setRemaining(null);
    setProgress(null);
    try {
      const result = await reviewKarivProducts(sourceForm());
      if (result.success) setReview(result.data);
      else setError(result.error);
    } catch {
      setError("Could not check both ECOM and Google. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  const ids = remaining ?? review?.readyIds ?? [];
  async function sync() {
    if (busy || !ids.length || !review || review.paused) return;
    const run = new AbortController();
    controller.current = run;
    setBusy("send");
    setError("");
    setProgress(initialProgress(ids.length));
    try {
      const outcome = await syncMerchantSelection(ids, batch => syncKarivProducts(sourceForm(), batch),
        run.signal, setProgress);
      setRemaining(outcome.retryIds);
      if (outcome.error) setError(outcome.error);
    } finally {
      controller.current = null;
      setBusy(null);
    }
  }

  return (
    <Card id="product-sync" className="mt-6 max-w-3xl scroll-mt-20">
      <CardHeader>
        <CardTitle className="text-base">Product sync</CardTitle>
        <p className="text-sm text-muted-foreground">
          Check your German watch listings against this API source before sending products.
          Existing offers in other sources stay where they are.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant={review ? "outline" : "default"} disabled={!!busy} onClick={check}>
            {busy === "check" ? "Checking products…" : review ? "Refresh counts" : "Check products"}
          </Button>
          <Button type="button" disabled={!!busy || !ids.length || !!review?.paused} onClick={sync}>
            {busy === "send" ? "Syncing…" : remaining?.length ? "Retry remaining (" + ids.length + ")" : "Sync eligible watches"}
          </Button>
          {busy === "send" && <Button type="button" variant="outline"
            onClick={() => controller.current?.abort()}>Stop after batch</Button>}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {progress && <div role="status" className="space-y-1 text-sm">
          <p>Accepted by Google {progress.synced} of {progress.total} · Skipped {progress.skipped} · Failed {progress.failed}</p>
          {!busy && <p className="text-muted-foreground">
            Google processes submissions separately. Refresh counts in a few minutes to check the API source.
          </p>}
          {progress.issues.length > 0 && <details>
            <summary className="cursor-pointer">View skipped or failed watches</summary>
            {progress.issues.map(row => <p key={row.productId}>{row.name} — {row.error}</p>)}
          </details>}
        </div>}
        {review && <div aria-live="polite" className="space-y-4">
          <dl className="grid grid-cols-3 gap-3 rounded-lg bg-muted/60 p-3">
            {([["Active listings", review.active], ["Ready to sync", review.readyIds.length],
              ["In this Google source", review.processed]] as const).map(([label, count]) => (
              <div key={label} className="flex flex-col-reverse justify-end gap-1">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="text-xl font-semibold tabular-nums">{count}</dd>
              </div>
            ))}
          </dl>
          {!review.paused && <p className="text-sm">
            {review.readyIds.length - review.matched} new · {review.matched} already in this source · {review.conflicts} in another source
          </p>}
          {review.processed > review.matched && <p className="text-sm">
            {review.processed - review.matched} Google offers are outside this selection. Review them in Merchant Center. Sync leaves them untouched.
          </p>}
          {Object.keys(review.reasons).length > 0 && <div className="space-y-2">
            <p className="text-sm font-medium">Why watches are excluded</p>
            <p className="text-xs text-muted-foreground">One watch can have several issues.</p>
            <ul className="divide-y text-sm">
              {Object.entries(review.reasons).sort((a, b) => b[1] - a[1]).map(([key, count]) =>
                <li key={key} className="flex justify-between gap-4 py-1.5">
                  <span>{labels[key] ?? key.replaceAll("_", " ")}</span><span className="font-medium tabular-nums">{count}</span>
                </li>)}
            </ul>
          </div>}
          {review.unavailable.length > 0 && <details className="text-sm">
            <summary className="cursor-pointer font-medium">Unavailable watches ({review.unavailable.length})</summary>
            <ul className="mt-2 space-y-2">
              {review.unavailable.map(row => <li key={row.id}>
                <Link className="underline" href={"/dashboard/products/" + row.id + "/edit"}>{row.name}</Link>
                <p className="text-xs text-muted-foreground">{row.reason}</p>
              </li>)}
            </ul>
          </details>}
          <Link className="inline-block text-sm font-medium underline" href="/dashboard/market/xml-feed-urls?review=1">
            Review individual watch details
          </Link>
        </div>}
      </CardContent>
    </Card>
  );
}

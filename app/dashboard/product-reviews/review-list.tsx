"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, ChevronLeft, ChevronRight, ExternalLink, RefreshCw, Search, Star, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { DashboardReview } from "@/lib/product-reviews";
import { moderateProductReview } from "./actions";

const pageSize = 20;
const filters = ["pending", "approved", "rejected", "all"] as const;
const labels = { pending: "Pending", approved: "Approved", rejected: "Rejected", all: "All" };
const time = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

function productUrl(domain: string | null, path: string) {
  if (!domain || !path) return null;
  try {
    const store = new URL(/^https?:\/\//i.test(domain) ? domain : "https://" + domain);
    const link = new URL(path, store.origin);
    if (link.protocol !== "https:" || link.origin !== store.origin || link.username || link.password) return null;
    return link.href;
  } catch {
    return null;
  }
}

export function ReviewList({ reviews, domain }: { reviews: DashboardReview[]; domain: string | null }) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [filter, setFilter] = useState<(typeof filters)[number]>("pending");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const sorted = useMemo(() => [...reviews].sort((a, b) => b.created - a.created), [reviews]);
  const query = search.trim().toLowerCase();
  const counts = { pending: 0, approved: 0, rejected: 0, all: reviews.length };
  const matches = sorted.filter((review) => {
    counts[review.status]++;
    if (filter !== "all" && review.status !== filter) return false;
    return !query || [review.productName, review.sku, review.slug, review.name, review.email, review.comment]
      .some((field) => field.toLowerCase().includes(query));
  });
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const current = Math.min(page, pages);
  const start = (current - 1) * pageSize;

  function moderate(review: DashboardReview, status: "approved" | "rejected" | "deleted") {
    if (busy) return;
    if (status === "deleted" && !window.confirm(
      "Permanently delete the review by " + review.name + " for " + review.productName + "? This cannot be undone.",
    )) return;
    setError("");
    startTransition(async () => {
      try {
        const result = await moderateProductReview(review.id, status, review.status);
        if (result.ok) toast.success("Review " + status);
        else setError(result.error);
      } catch {
        setError("Couldn’t confirm the change. Check the review’s status before trying again.");
      }
      router.refresh();
    });
  }

  return (
    <section className="mt-6 space-y-4" aria-label="Manage reviews">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-1">
          {filters.map((value) => (
            <Button
              key={value}
              size="sm"
              variant={filter === value ? "default" : "ghost"}
              aria-pressed={filter === value}
              onClick={() => { setFilter(value); setPage(1); }}
            >
              {labels[value]} <span className="tabular-nums opacity-80">{counts[value]}</span>
            </Button>
          ))}
        </div>
        <div className="flex w-full gap-2 sm:w-auto">
          <div className="relative min-w-0 flex-1 sm:w-72">
            <Search aria-hidden="true" className="absolute top-2.5 left-3 size-4 text-muted-foreground" />
            <Input
              className="h-9 pl-9"
              type="search"
              value={search}
              placeholder="Search product, reviewer or comment"
              aria-label="Search product, SKU, reviewer, email or comment"
              onChange={(event) => { setSearch(event.target.value); setPage(1); }}
            />
          </div>
          <Button
            variant="outline"
            size="icon"
            aria-label="Refresh reviews"
            title="Refresh reviews"
            disabled={busy}
            onClick={() => { setError(""); startTransition(() => router.refresh()); }}
          >
            <RefreshCw className={busy ? "size-4 animate-spin" : "size-4"} />
          </Button>
        </div>
      </div>

      {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{error}</p>}
      {!matches.length ? (
        <Card>
          <CardContent className="px-5 py-12 text-center">
            <Star aria-hidden="true" className="mx-auto mb-3 size-7 text-muted-foreground" />
            <h2 className="font-medium">
              {query ? "No matching reviews" : filter === "all" ? "No reviews yet" : "No " + filter + " reviews"}
            </h2>
            {query ? (
              <Button variant="link" onClick={() => { setSearch(""); setPage(1); }}>Clear search</Button>
            ) : filter === "pending" && (
              <p className="mt-1 text-sm text-muted-foreground">New reviews will appear here for approval.</p>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3" aria-busy={busy}>
          <p className="text-xs text-muted-foreground" role="status">
            Showing {start + 1}–{Math.min(start + pageSize, matches.length)} of {matches.length}
          </p>
          {matches.slice(start, start + pageSize).map((review) => {
            const href = productUrl(domain, review.productPath);
            const created = new Date(review.created);
            return (
              <Card key={review.id}>
                <CardContent className="space-y-3 p-5 [overflow-wrap:anywhere]">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <h2 className="font-medium">
                        {href ? (
                          <a href={href} target="_blank" rel="noopener noreferrer" className="hover:underline">
                            {review.productName} <ExternalLink aria-hidden="true" className="inline size-3.5" />
                          </a>
                        ) : review.productName}
                      </h2>
                      {review.sku && <p className="text-xs text-muted-foreground">SKU {review.sku}</p>}
                    </div>
                    <Badge variant={review.status === "pending" ? "default" : "secondary"}>{labels[review.status]}</Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="flex gap-0.5" role="img" aria-label={review.rating + " out of 5 stars"}>
                      {[1, 2, 3, 4, 5].map((star) => (
                        <Star key={star} className={star <= review.rating ? "size-4 fill-current text-amber-500" : "size-4 text-muted-foreground/50"} />
                      ))}
                    </span>
                    {review.verified && <Badge variant="outline">Verified purchase</Badge>}
                    <time className="text-xs text-muted-foreground" dateTime={created.toISOString()}>{time.format(created)} UTC</time>
                  </div>
                  <p className="whitespace-pre-wrap text-sm leading-relaxed">{review.comment}</p>
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{review.name}</p>
                      <p className="text-sm text-muted-foreground">{review.email}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={"Manage review by " + review.name}>
                      {review.status !== "approved" && (
                        <Button size="sm" disabled={busy} onClick={() => moderate(review, "approved")}>
                          <Check aria-hidden="true" /> Approve
                        </Button>
                      )}
                      {review.status !== "rejected" && (
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => moderate(review, "rejected")}>
                          <X aria-hidden="true" /> Reject
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={() => moderate(review, "deleted")}>
                        <Trash2 aria-hidden="true" /> Delete
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
      {pages > 1 && (
        <nav className="flex items-center justify-between gap-2" aria-label="Review pages">
          <Button variant="outline" size="sm" disabled={current === 1} onClick={() => setPage(current - 1)}>
            <ChevronLeft aria-hidden="true" /> Previous
          </Button>
          <span className="text-sm">Page {current} of {pages}</span>
          <Button variant="outline" size="sm" disabled={current === pages} onClick={() => setPage(current + 1)}>
            Next <ChevronRight aria-hidden="true" />
          </Button>
        </nav>
      )}
    </section>
  );
}

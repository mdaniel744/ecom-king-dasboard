import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getCurrentStore } from "@/lib/get-current-store";
import { APEX_STORE_ID, listReviews, type DashboardReview } from "@/lib/product-reviews";
import { ReviewList } from "./review-list";

export default async function ProductReviewsPage() {
  const store = await getCurrentStore();
  if (store.id !== APEX_STORE_ID) return (
    <div>
      <h1 className="text-2xl font-semibold">Product Reviews</h1>
      <p className="mt-6 text-sm text-muted-foreground">Review collection is not connected for {store.name}.</p>
    </div>
  );
  let reviews: DashboardReview[] | null;
  try {
    reviews = await listReviews(store.id);
  } catch {
    // Keep service errors and customer details out of the error response.
    reviews = null;
  }

  return (
    <div>
      <h1 className="text-2xl font-semibold">Product Reviews</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Only approved reviews appear on {store.name}. Customer emails stay private.
      </p>

      {reviews === null ? (
        <div role="alert" className="mt-6 rounded-lg border bg-card px-6 py-10 text-center">
          <AlertCircle aria-hidden="true" className="mx-auto size-6 text-muted-foreground" />
          <h2 className="mt-3 font-medium">Couldn’t load reviews for {store.name}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Try again or check the store’s review connection.
          </p>
          <Button asChild variant="outline" className="mt-4">
            <a href="/dashboard/product-reviews">Try again</a>
          </Button>
        </div>
      ) : (
        <ReviewList key={store.id} reviews={reviews} domain={store.domain} />
      )}
    </div>
  );
}

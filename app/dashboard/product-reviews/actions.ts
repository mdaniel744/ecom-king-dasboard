"use server";

import { revalidatePath } from "next/cache";
import { getCurrentStore } from "@/lib/get-current-store";
import { changeReview, type DashboardReview } from "@/lib/product-reviews";

export async function moderateProductReview(
  id: string,
  status: "approved" | "rejected" | "deleted",
  expected: DashboardReview["status"]
): Promise<{ ok: true } | { ok: false; error: string }> {
  const store = await getCurrentStore();
  try {
    const result = await changeReview(store.id, { id, status, expected });
    revalidatePath("/dashboard/product-reviews");
    if (result === "changed") {
      return { ok: false, error: "Another moderator changed this review. Check its current status." };
    }
    if (result === "ineligible") {
      return { ok: false, error: "This review is no longer eligible for publication." };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: "Couldn't save the change. Refresh the reviews and try again." };
  }
}

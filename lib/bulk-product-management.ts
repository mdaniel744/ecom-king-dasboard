import type { ActionResult } from "./action-result";

// Keep each PostgREST ID filter below typical proxy URL limits.
export const CATALOG_PRODUCT_BATCH_SIZE = 100;
export type BulkProductOperation = "active" | "draft" | "delete";
export type BulkProductInput = {
  operation: BulkProductOperation;
  productIds: string[];
  familyId?: string;
};

type SubmitProductBatch = (input: BulkProductInput) => Promise<ActionResult<{ affectedProducts: number }>>;

export async function manageProductSelection(
  productIds: readonly string[],
  operation: BulkProductOperation,
  submit: SubmitProductBatch
): Promise<{ affectedProducts: number; remainingIds: string[]; error: string | null }> {
  const ids = [...new Set(productIds)];
  let affectedProducts = 0;
  for (let offset = 0; offset < ids.length; offset += CATALOG_PRODUCT_BATCH_SIZE) {
    const batch = ids.slice(offset, offset + CATALOG_PRODUCT_BATCH_SIZE);
    try {
      const result = await submit({ operation, productIds: batch });
      if (!result.success) return { affectedProducts, remainingIds: ids.slice(offset), error: result.error };
      affectedProducts += result.data.affectedProducts;
    } catch {
      return {
        affectedProducts,
        remainingIds: ids.slice(offset),
        error: "The last batch could not be confirmed. Check the refreshed list before retrying.",
      };
    }
  }
  return { affectedProducts, remainingIds: [], error: null };
}

import "server-only";
import { createHmac } from "node:crypto";
import { z } from "zod";

export const APEX_STORE_ID = "1359cfac-a36c-4e62-ba46-2aae88164181";
const endpoint = "https://www.apexrelaysports.com/api/ecom/reviews";

const status = z.enum(["pending", "approved", "rejected"]);
const review = z.object({
  id: z.string().uuid(), slug: z.string(), sku: z.string(),
  status, name: z.string(), email: z.string(), comment: z.string(),
  productName: z.string(), productPath: z.string(), verified: z.boolean(),
  created: z.number().int(), rating: z.number().int().min(1).max(5),
});
export type DashboardReview = z.infer<typeof review>;
const responsePage = z.object({
  reviews: z.array(review).max(200),
  after: z.string().uuid().nullable(),
});

function credential() {
  const dedicated = process.env.APEX_REVIEW_TOKEN?.trim();
  if (dedicated && /^[A-Za-z0-9_-]{43}$/.test(dedicated)) return dedicated;
  const serverKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (dedicated || !serverKey || serverKey.length < 32 ||
      process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "") !== "https://wizrktgdocaemfkzlkxp.supabase.co") {
    throw new Error("Review connection is unavailable.");
  }
  // A store-specific credential, independent of any customer or browser session.
  // Apex holds only its verifier and cannot use it to access Supabase.
  return createHmac("sha256", serverKey).update("ecom:apex-reviews:v1:" + APEX_STORE_ID).digest("base64url");
}

async function request(storeId: string, command: Record<string, string | undefined>) {
  if (storeId !== APEX_STORE_ID || process.env.LOCAL_DEMO_MODE === "true") {
    throw new Error("Review management is unavailable for this store.");
  }
  return fetch(endpoint, {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + credential() },
    body: JSON.stringify({ ...command, storeId }),
  });
}

// getCurrentStore() is evaluated by the authenticated dashboard on every request.
export async function listReviews(storeId: string): Promise<DashboardReview[]> {
  if (storeId !== APEX_STORE_ID || process.env.LOCAL_DEMO_MODE === "true") return [];
  const records: DashboardReview[] = [];
  const visited = new Set<string>();
  let after: string | undefined;
  do {
    const res = await request(storeId, { op: "list", after });
    if (!res.ok) throw new Error("Cannot load reviews.");
    const page = responsePage.parse(await res.json());
    records.push(...page.reviews);
    after = page.after ?? undefined;
    if (after && visited.has(after)) throw new Error("Cannot load reviews.");
    if (after) visited.add(after);
  } while (after);
  return records;
}

// Check the store credential without retrieving reviews or customer information.
export async function reviewConnectionReady() {
  const res = await request(APEX_STORE_ID, { op: "health" });
  return res.ok && (await res.json()).ready === true;
}

const mutation = z.object({
  id: z.string().uuid(), expected: status, status: z.enum(["approved", "rejected", "deleted"]),
});
export async function changeReview(storeId: string, input: unknown) {
  const command = mutation.parse(input);
  const res = await request(storeId, { op: "moderate", ...command });
  if (res.status === 409) return "changed";
  if (res.status === 422) return "ineligible";
  if (!res.ok || (await res.json()).ok !== true) throw new Error("Moderation failed.");
  return "ok";
}

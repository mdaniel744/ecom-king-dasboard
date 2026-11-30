import { timingSafeEqual } from "node:crypto";
import { runKarivGmcWorker } from "@/lib/kariv-gmc-worker";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: Request) {
  const expected = process.env.KARIV_GMC_WEBHOOK_SECRET;
  const candidate = request.headers.get("x-kariv-gmc-secret");
  if (!expected || !candidate) return Response.json({ error: "Unauthorized." }, { status: 401 });
  const left = Buffer.from(candidate);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  }

  // The caller may only wake the queue. Source, account, tenant, listing and
  // operation are resolved from durable server-side state.
  try {
    return Response.json(await runKarivGmcWorker());
  } catch (error) {
    console.error("Kariv Merchant worker stopped", error instanceof Error ? error.message : "Database operation failed.");
    return Response.json({ error: "Merchant worker unavailable." }, { status: 503 });
  }
}

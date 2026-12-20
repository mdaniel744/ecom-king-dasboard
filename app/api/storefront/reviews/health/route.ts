import { reviewConnectionReady } from "@/lib/product-reviews";

// A bounded, data-free probe for monitoring both halves of the connection.
let check: { until: number; ready: Promise<boolean> } | undefined;

export async function GET() {
  if (!check || check.until <= Date.now()) {
    check = {
      until: Date.now() + 30000,
      ready: reviewConnectionReady().catch(() => false),
    };
  }
  const ready = await check.ready;
  return Response.json(
    { service: "apex-reviews", ready },
    { status: ready ? 200 : 503, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } },
  );
}

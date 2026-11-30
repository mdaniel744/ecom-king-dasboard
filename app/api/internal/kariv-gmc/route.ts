// Older Supabase installations can still send wake requests during rollout.
export function POST() {
  return Response.json(
    { message: "Kariv products are published through the scheduled XML feed." },
    { status: 410, headers: { "Cache-Control": "no-store" } },
  );
}

// Older Supabase installations can still send wake requests during rollout.
export function POST() {
  return Response.json(
    { message: "This worker is retired. Use Product sync under Market > Google Merchant Center or schedule the XML feed separately." },
    { status: 410, headers: { "Cache-Control": "no-store" } },
  );
}

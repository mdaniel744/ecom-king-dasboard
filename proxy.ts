import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { KARIV_GLAMOUR_STORE_ID } from "@/lib/tenant-ids";

const publicRoutes = [
  "/",
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/api/feeds(.*)",
  "/api/storefront/prices(.*)",
  "/api/storefront/reviews/health",
  "/api/storefront/checkout(.*)",
  "/api/storefront/inquiries(.*)",
  // Called by Postgres triggers (pg_net), not signed-in users. Each endpoint
  // authenticates its request with its own shared webhook secret.
  "/api/inquiries/notify",
  "/api/orders/invoice",
  "/api/submissions/notify",
  "/api/clerk/user-created",
  "/api/products/translate",
  "/api/internal/kariv-gmc",
  ...(process.env.LOCAL_DEMO_MODE === "true"
    ? ["/dashboard(.*)", "/api/products/export", "/api/products/import"]
    : []),
];

const isPublicRoute = createRouteMatcher(publicRoutes);

const withClerk = clerkMiddleware(async (auth, request) => {
  if (!isPublicRoute(request)) {
    await auth.protect();
  }
});

const karivFeedPath = `/api/feeds/${KARIV_GLAMOUR_STORE_ID}/google.xml`;
const karivMetaFeedPath = `/api/feeds/${KARIV_GLAMOUR_STORE_ID}/meta.xml`;

const karivMetaMarketPath = `/api/feeds/${KARIV_GLAMOUR_STORE_ID}/meta.csv`;

export default function proxy(request: NextRequest, event: NextFetchEvent) {
  // Scheduled catalog fetches have no storefront or dashboard login session.
  if ((request.nextUrl.pathname === karivFeedPath || request.nextUrl.pathname === karivMetaFeedPath || request.nextUrl.pathname === karivMetaMarketPath) &&
      (request.method === "GET" || request.method === "HEAD")) {
    return NextResponse.next();
  }
  return withClerk(request, event);
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html|css|js|gif|svg|jpg|jpeg|png|woff|woff2|ico|csv|docx|xlsx|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};

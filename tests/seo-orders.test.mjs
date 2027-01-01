import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Exercise the actual PostgREST query builder against a stubbed transport only.
process.env.LOCAL_DEMO_MODE = "false";
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://orders.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
const load = createJiti(import.meta.url, { fsCache: false, alias: {
  "@": fileURLToPath(new URL("../", import.meta.url)),
  "server-only": fileURLToPath(new URL("../node_modules/next/dist/compiled/server-only/empty.js", import.meta.url)),
} });
const { loadOrders } = load("../lib/seo/orders.ts");
const { KARIV_GLAMOUR_STORE_ID: kariv, APEX_STORE_ID: other } = load("../lib/tenant-ids.js");
const date = "2026-12-31";
const invoice = {
  created_at: date + "T08:00:00+00:00", country: "de", currency: "EUR", total_amount: "1234.56",
  purchase_route: "manual_review", purchase_status: "awaiting_seller_confirmation",
  escrow_status: "pending_review", origin: "invoice_order", is_test: null,
};
function pages(t, ...responses) {
  const urls = [];
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(String(input));
    urls.push(url);
    const { rows = [], total = rows.length, status = 200 } = responses.shift();
    return Response.json(rows, { status, headers: { "Content-Range": "*/" + total } });
  });
  return urls;
}

test("Kariv scope, privacy, inclusive Pacific date bounds and stable paging with server row caps", async t => {
  const urls = pages(t,
    { rows: [invoice], total: 2 },
    { rows: [{ ...invoice, country: "Deutschland", total_amount: 0.12, created_at: "2027-01-01T07:59:59.999999Z",
      purchase_route: "escrow", purchase_status: "paid", escrow_status: "funds_secured" }], total: 2 });
  assert.deepEqual(await loadOrders(kariv, date, date), [
    { date, country: "DE", currency: "EUR", value: 1234.68, orders: 2, paid: 1 },
  ]);
  assert.equal(urls.length, 2);
  for (const [index, url] of urls.entries()) {
    assert.equal(url.pathname, "/rest/v1/orders");
    const params = url.searchParams;
    assert.equal(params.get("store_id"), "eq." + kariv);
    assert.deepEqual(params.getAll("created_at"), ["gte.2026-12-31T08:00:00.000Z", "lt.2027-01-01T08:00:00.000Z"]);
    assert.equal(params.get("order"), "created_at.asc,id.asc");
    assert.equal(params.get("offset"), String(index));
    assert.match(params.get("select"), /country:shipping_address->>country/);
    assert.doesNotMatch(params.get("select"), /\*|buyer|email|idempotency|payment|(?:^|,)shipping_address(?:,|$)/);
  }
});

test("excludes historical requests, manual inquiries, tests, cancellations and refunds", async t => {
  pages(t, { rows: [
    { ...invoice, origin: "availability_request" },
    { ...invoice, origin: null },
    { ...invoice, origin: "test_order" },
    { ...invoice, is_test: "true" },
    { ...invoice, purchase_status: "cancelled" },
    { ...invoice, purchase_status: "paid", escrow_status: "cancelled" },
  ] });
  assert.deepEqual(await loadOrders(kariv, date, date), []);
});

test("separates paid count from gross value, preserving dates, unknown markets and currencies", async t => {
  pages(t, { rows: [
    { ...invoice, country: "Německo", total_amount: 0.1 },
    { ...invoice, country: "DE", total_amount: 0.2, origin: null, purchase_route: "escrow", escrow_status: "funds_released" },
    { ...invoice, country: "DE", total_amount: 4000, currency: "czk", purchase_route: "escrow", purchase_status: "delivered" },
    { ...invoice, country: "XX", total_amount: 33 },
    { ...invoice, country: "UK", total_amount: 222, created_at: "2027-01-01T08:00:00Z" },
  ] });
  assert.deepEqual(await loadOrders(kariv, date, "2027-01-01"), [
    { date, country: "DE", currency: "EUR", orders: 2, paid: 1, value: 0.3 },
    { date, country: "DE", currency: "CZK", orders: 1, paid: 1, value: 4000 },
    { date, country: "ZZ", currency: "EUR", orders: 1, paid: 0, value: 33 },
    { date: "2027-01-01", country: "GB", currency: "EUR", orders: 1, paid: 0, value: 222 },
  ]);
});

test("23-hour and 25-hour reporting days use the correct UTC boundaries", async t => {
  const urls = pages(t, {}, {});
  for (const day of ["2026-03-08", "2026-11-01"]) assert.deepEqual(await loadOrders(kariv, day, day), []);
  assert.deepEqual(urls.map(u => u.searchParams.getAll("created_at")), [
    ["gte.2026-03-08T08:00:00.000Z", "lt.2026-03-09T07:00:00.000Z"],
    ["gte.2026-11-01T07:00:00.000Z", "lt.2026-11-02T08:00:00.000Z"],
  ]);
});

test("rejects wrong tenants and malformed date ranges before a database call", async t => {
  const urls = pages(t);
  await assert.rejects(loadOrders(other, date, date), /store/);
  await assert.rejects(loadOrders(kariv, "2026-02-30", date), /date/);
  await assert.rejects(loadOrders(kariv, date, "2026-12-30"), /period/);
  assert.equal(urls.length, 0);
});

test("missing columns, bad responses and incomplete pages never masquerade as zero orders", async t => {
  pages(t, { status: 400 }, { rows: [{ ...invoice, purchase_route: "unknown" }] },
    { rows: [{ ...invoice, total_amount: null }] }, { rows: [invoice], total: 2 }, { total: 2 });
  await assert.rejects(loadOrders(kariv, date, date), /unavailable/);
  await assert.rejects(loadOrders(kariv, date, date), /Unrecognized/);
  await assert.rejects(loadOrders(kariv, date, date), /Unrecognized/);
  await assert.rejects(loadOrders(kariv, date, date), /Refresh/);
});

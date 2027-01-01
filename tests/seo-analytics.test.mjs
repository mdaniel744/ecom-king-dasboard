import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const load = createJiti(import.meta.url, { fsCache: false, alias: {
  "server-only": fileURLToPath(new URL("../node_modules/next/dist/compiled/server-only/empty.js", import.meta.url)),
} });
const { analyticsReport } = load("../lib/seo/analytics-model.ts");

const start = "2026-12-01", end = "2026-12-28";
const run = (request) => analyticsReport("123456", start, end, request);
const row = (date, country, ...metrics) => ({
  dimensionValues: [{ value: date }, { value: country }],
  metricValues: metrics.map(value => ({ value: String(value) })),
});
const report = (...rows) => ({ rows, rowCount: rows.length });

test("GA4 is optional, requires a numeric property and accepts only ordered ISO days", async () => {
  const unused = () => assert.fail("Unexpected network request");
  assert.equal(await analyticsReport(undefined, start, end, unused), null);
  for (const id of ["G-ABC", "0", "123:runReport", "properties/123", "../1"]) {
    await assert.rejects(analyticsReport(id, start, end, unused), /property/);
  }
  await assert.rejects(analyticsReport("123", end, start, unused), /date range/);
  await assert.rejects(analyticsReport("123", "2026-02-30", end, unused), /date range/);
});

test("GA4 isolates Kariv organic sessions and separates purchasing sessions from transactions", async () => {
  const data = await run(async (url, body) => {
    assert.equal(url, "https://analyticsdata.googleapis.com/v1beta/properties/123456:runReport");
    assert.deepEqual(body.dateRanges, [{ startDate: start, endDate: end }]);
    assert.deepEqual(body.dimensions.map(x => x.name), ["date", "countryId"]);
    assert.deepEqual(body.metrics.map(x => x.name), ["sessions", "ecommercePurchases", "sessionKeyEventRate:purchase"]);
    assert.deepEqual(body.dimensionFilter.andGroup.expressions.map(({ filter }) =>
      [filter.fieldName, filter.stringFilter.matchType, filter.stringFilter.value]),
    [["hostName", "EXACT", "24kariv.com"], ["sessionDefaultChannelGroup", "EXACT", "Organic Search"]]);
    return report(row("20261201", "fr", 9, 3, 0.22222222), row("20261228", "(not set)", 4, 0, 0));
  });
  assert.deepEqual(data, [
    { date: start, country: "FR", sessions: 9, purchases: 3, converted: 2 },
    { date: end, country: "ZZ", sessions: 4, purchases: 0, converted: 0 },
  ]);
});

test("missing or inconsistent purchase tracking never generates a false conversion rate", async () => {
  assert.deepEqual(await run(async () => ({})), []);
  for (const data of [row("20261201", "DE", 10, 0, 0), row("20261201", "DE", 10, 1, 0),
                       row("20261201", "DE", 10, 1, 0.5), row("20261201", "DE", 10, 2)]) {
    assert.equal((await run(async () => report(data)))[0].converted, null);
  }
  let calls = 0;
  const data = await run(async (_, body) => {
    if (++calls === 1) throw Object.assign(new Error("Unavailable purchase metric"), { status: 400 });
    assert.equal(body.metrics.length, 2);
    return report(row("20261228", "DE", 3, 1));
  });
  assert.deepEqual(data, [{ date: end, country: "DE", sessions: 3, purchases: 1, converted: null }]);
  assert.equal(calls, 2);
});

test("rejects partial reports, malformed rows and access failures", async () => {
  for (const response of [
    { rowCount: 5, rows: [] },
    { metadata: { dataLossFromOtherRow: true } },
    { metadata: { samplingMetadatas: [{}] } },
    { metadata: { schemaRestrictionResponse: { activeMetricRestrictions: [{}] } } },
    report(row("20261229", "DE", 10, 0, 0)),
    report(row("20261201", "DE", "bad", 0, 0)),
  ]) await assert.rejects(run(async () => response), /GA4/);
  let calls = 0;
  await assert.rejects(run(async () => { calls++; throw Object.assign(new Error("Denied"), { status: 403 }); }), /Denied/);
  assert.equal(calls, 1);
});

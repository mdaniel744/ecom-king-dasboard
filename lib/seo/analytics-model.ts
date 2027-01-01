import "server-only";

export type AnalyticsRow = {
  date: string;
  country: string;
  sessions: number;
  purchases: number;
  converted: number | null;
};

type Report = {
  rowCount?: number;
  rows?: Array<{
    dimensionValues: Array<{ value?: string }>;
    metricValues: Array<{ value?: string }>;
  }>;
  metadata?: {
    dataLossFromOtherRow?: boolean;
    samplingMetadatas?: unknown[];
    schemaRestrictionResponse?: { activeMetricRestrictions?: unknown[] };
  };
};

function validDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;
}

function count(value?: string) {
  if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error("Invalid GA4 count.");
  }
  return Number(value);
}

export async function analyticsReport(
  configuredId: string | undefined,
  startDate: string,
  endDate: string,
  request: (url: string, body: unknown) => Promise<Report>
): Promise<AnalyticsRow[] | null> {
  const id = configuredId?.trim();
  if (!id) return null;
  if (!/^[1-9]\d{0,18}$/.test(id)) throw new Error("Expected a numeric GA4 property ID.");
  if (!validDate(startDate) || !validDate(endDate) || endDate < startDate) {
    throw new Error("Invalid GA4 date range.");
  }

  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${id}:runReport`;
  const exact = (fieldName: string, value: string) => ({
    filter: { fieldName, stringFilter: { matchType: "EXACT", value } },
  });
  const run = (useRate: boolean) => request(url, {
    dateRanges: [{ startDate, endDate }],
    dimensions: [{ name: "date" }, { name: "countryId" }],
    metrics: [
      { name: "sessions" }, { name: "ecommercePurchases" },
      ...(useRate ? [{ name: "sessionKeyEventRate:purchase" }] : []),
    ],
    dimensionFilter: { andGroup: { expressions: [
      exact("hostName", "24kariv.com"), exact("sessionDefaultChannelGroup", "Organic Search"),
    ] } },
    // Date × country is below this limit even for a full year. Refuse partial reports.
    limit: "250000",
  });

  let report: Report;
  let useRate = true;
  try {
    report = await run(true);
  } catch (error) {
    // Unregistered key events cause INVALID_ARGUMENT. Preserve sessions in that case.
    if ((error as { status?: number })?.status !== 400) throw error;
    useRate = false;
    report = await run(false);
  }
  const { rows = [], rowCount = 0, metadata } = report;
  if (rowCount !== rows.length || metadata?.dataLossFromOtherRow ||
      metadata?.samplingMetadatas?.length || metadata?.schemaRestrictionResponse?.activeMetricRestrictions?.length) {
    throw new Error("GA4 returned partial results.");
  }
  const result: AnalyticsRow[] = rows.map(({ dimensionValues, metricValues }) => {
    const [day, region] = dimensionValues.map((item) => item.value ?? "");
    const date = day?.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
    if (!validDate(date) || date < startDate || date > endDate) throw new Error("Invalid GA4 row date.");
    const country = /^[a-z]{2}$/i.test(region) ? region.toUpperCase() : "ZZ";
    const sessions = count(metricValues[0]?.value);
    const purchases = count(metricValues[1]?.value);
    // Repeated purchases in one session count only once for the conversion rate.
    const rate = useRate && metricValues[2]?.value?.trim() ? Number(metricValues[2].value) : NaN;
    const n = Math.round(rate * sessions);
    const converted = rate >= 0 && rate <= 1 && n <= purchases && (n > 0) === (purchases > 0)
      ? n : null;
    return { date, country, sessions, purchases, converted };
  });
  // Do not report a 0% rate when there is no evidence purchase tracking is active.
  if (!result.some((row) => row.purchases > 0)) {
    for (const row of result) row.converted = null;
  }
  return result;
}

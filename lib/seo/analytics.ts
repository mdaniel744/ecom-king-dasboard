import "server-only";
import { googleRequest } from "./google";
import { analyticsReport } from "./analytics-model";

export function loadAnalytics(start: string, end: string) {
  return analyticsReport(process.env.KARIV_GA4_PROPERTY_ID, start, end,
    (url, body) => googleRequest("analytics", url, body));
}

import "server-only";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { KARIV_GLAMOUR_STORE_ID } from "@/lib/tenant-ids.js";

export type OrderTotal = {
  date: string;
  country: string;
  orders: number;
  paid: number;
  currency: string;
  value: number;
};

// Search Console groups days in Pacific time, including on DST transition days.
const timeZone = "America/Los_Angeles";
const pacificDay = new Intl.DateTimeFormat("en-CA", {
  timeZone, year: "numeric", month: "2-digit", day: "2-digit",
});
const pacificHour = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", hour: "2-digit" });

function midnight(date: string, nextDay = false) {
  // At 08:00 UTC, Los Angeles is at 00:00 or 01:00, before the local DST change.
  const instant = new Date(date + "T08:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+instant) || instant.toISOString().slice(0, 10) !== date) {
    throw new Error("Invalid reporting date.");
  }
  if (nextDay) instant.setUTCDate(instant.getUTCDate() + 1);
  instant.setUTCHours(8 - Number(pacificHour.format(instant)));
  return instant.toISOString();
}

// New checkout rows contain ISO codes. Some historical profiles used localized names.
const regions = new Map<string, string>();
const countryKey = (name: string) => name.trim().normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();
const countryCodes = (
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ " +
  "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
  "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP " +
  "KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS " +
  "MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS " +
  "RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW " +
  "TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW"
).split(" ");
for (const locale of ["de", "en", "fr", "es", "cs"]) {
  const names = new Intl.DisplayNames([locale], { type: "region" });
  for (const code of countryCodes) regions.set(countryKey(names.of(code)!), code);
}
for (const code of countryCodes) regions.set(code, code);
regions.set("UK", "GB");
regions.set("CZECH REPUBLIC", "CZ");

const currencies = new Set(Intl.supportedValuesOf("currency"));
const rowSchema = z.object({
  created_at: z.iso.datetime({ offset: true }),
  country: z.string().nullable(),
  currency: z.string().trim().toUpperCase().refine(code => currencies.has(code)),
  total_amount: z.union([z.number(), z.string().regex(/^\d+(?:\.\d+)?$/)]).transform(Number).pipe(z.number().positive()),
  purchase_route: z.enum(["manual_review", "kariv_direct", "dealer_direct", "escrow"]),
  purchase_status: z.enum(["pending", "awaiting_seller_confirmation", "awaiting_payment", "paid", "shipped", "delivered", "completed", "cancelled"]),
  escrow_status: z.enum(["pending_review", "dealer_accepted", "funds_secured", "shipped", "verified", "funds_released", "cancelled"]),
  origin: z.enum(["invoice_order", "availability_request", "test", "test_order"]).nullable(),
  is_test: z.enum(["true", "false"]).nullable(),
});

function record(totals: Map<string, OrderTotal>, input: unknown, start: string, end: string) {
  const result = rowSchema.safeParse(input);
  if (!result.success) throw new Error("Unrecognized order data.");
  const row = result.data;
  if (row.purchase_status === "cancelled" || row.escrow_status === "cancelled" ||
      row.origin === "test" || row.origin === "test_order" || row.is_test === "true") return;

  // Invoice orders are binding at checkout, even before the dealer issues an invoice.
  // Older availability requests were not binding at placement.
  if (row.origin === "availability_request" || (row.purchase_route === "manual_review" && row.origin !== "invoice_order")) return;
  const paid = ["paid", "shipped", "delivered", "completed"].includes(row.purchase_status) ||
    ["funds_secured", "shipped", "verified", "funds_released"].includes(row.escrow_status);

  const date = pacificDay.format(new Date(row.created_at));
  if (date < start || date > end) throw new Error("Order outside requested dates.");
  const country = regions.get(countryKey(row.country ?? "")) ?? "ZZ";
  const currency = row.currency;
  const key = [date, country, currency].join("/");
  const total = totals.get(key) ?? { date, country, currency, orders: 0, paid: 0, value: 0 };
  const cents = Math.round(row.total_amount * 100);
  if (cents / 100 !== row.total_amount || !Number.isSafeInteger(total.value + cents)) throw new Error("Invalid order amount.");
  total.orders++;
  if (paid) total.paid++;
  total.value += cents;
  totals.set(key, total);
}

/** Gross placed orders by destination, independent of acquisition channel. Both dates are inclusive. */
export async function loadOrders(storeId: string, start: string, end: string): Promise<OrderTotal[]> {
  if (storeId !== KARIV_GLAMOUR_STORE_ID) throw new Error("Unsupported order report store.");
  if (start > end) throw new Error("Invalid reporting period.");
  const from = midnight(start);
  const until = midnight(end, true);
  const totals = new Map<string, OrderTotal>();
  let expected: number | null = null;
  let offset = 0;
  do {
    // Never fetch names, contact details, full addresses, payment data or Clerk IDs.
    const { data, error, count } = await supabaseAdmin.from("orders")
      .select("created_at,currency,total_amount,purchase_route,purchase_status,escrow_status,country:shipping_address->>country,origin:purchase_policy_snapshot->>origin,is_test:purchase_policy_snapshot->>is_test", { count: "exact" })
      .eq("store_id", storeId)
      .gte("created_at", from).lt("created_at", until)
      .order("created_at").order("id")
      .range(offset, offset + 499);
    if (error || !Array.isArray(data) || count == null || !Number.isSafeInteger(count)) {
      throw new Error("Order reporting unavailable.");
    }
    expected ??= count;
    offset += data.length;
    if (expected !== count || offset > count || (!data.length && offset < count)) {
      throw new Error("Order results changed during reporting. Refresh to retry.");
    }
    for (const row of data) record(totals, row, start, end);
  } while (offset < expected);
  return Array.from(totals.values(), row => ({ ...row, value: row.value / 100 }));
}

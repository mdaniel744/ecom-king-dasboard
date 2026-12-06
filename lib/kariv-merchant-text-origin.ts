import { createHash } from "node:crypto";
import { stripHtml } from "./html.ts";

export const MERCHANT_TEXT_FIELDS = ["name", "description", "google_title", "google_description"] as const;
export type MerchantTextField = (typeof MERCHANT_TEXT_FIELDS)[number];
export type OriginField = `merchant_ai_${MerchantTextField}`;
type TextValues = Partial<Record<MerchantTextField, string | null>>;

export function merchantText(value: string) {
  return stripHtml(value.replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, " "));
}

export function merchantTextDigest(plain: string) {
  return createHash("sha256").update(plain, "utf8").digest("hex");
}

// Origin records do not replace the copy a reviewer approved or unlock it for
// automatic translation. Their digest identifies only the text actually saved.
export function editorOriginRows(
  form: FormData,
  submitted: TextValues,
  primary: TextValues,
  actualLocale: string,
  primaryLocale: string,
) {
  const rows: { fieldName: OriginField; locale: string; value: string; translator: "ai" }[] = [];
  for (const field of MERCHANT_TEXT_FIELDS) {
    const fieldName = `merchant_ai_${field}` as const;
    const submittedValue = submitted[field]?.trim();
    if (submittedValue && submittedValue === form.get(fieldName)) {
      rows.push({ fieldName, locale: actualLocale, value: merchantTextDigest(merchantText(submittedValue)), translator: "ai" });
    }
    // The save workflow uses a generative translation to produce primary copy
    // when an editor submits text in a different language.
    const translated = primary[field]?.trim();
    if (actualLocale !== primaryLocale && submittedValue && translated) {
      rows.push({ fieldName, locale: primaryLocale, value: merchantTextDigest(merchantText(translated)), translator: "ai" });
    }
  }
  return rows;
}

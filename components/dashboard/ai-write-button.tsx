"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CONTENT_LANGUAGE_OPTIONS } from "@/lib/merchant-locales";
import { aiWriteField } from "@/lib/ai-write";
import { KARIV_LISTING_ROLE } from "@/lib/kariv-listing-copy";

type Props = {
  /** Returns the current text value from the paired field */
  getValue: () => string;
  /** Called with the AI result — updates the paired field */
  onResult: (text: string) => void;
  /** Which field this is ("name", "description", etc.) — drives SEO instructions */
  fieldRole: string;
  /** The store's own language — defaults to this in the dropdown */
  defaultLocale?: string;
  /** Controlled output language. When set, the parent persists the choice. */
  targetLocale?: string;
  /** Actual input language, or "auto" to let the writer detect it. */
  sourceLocale?: string;
  /** Product forms use one clearly-labelled shared Writing language selector. */
  showLocaleSelector?: boolean;
};

/**
 * A compact [language dropdown] [✨ AI Write] button pair that sits inline
 * with a field label. The user types in any language, picks a target locale,
 * clicks the button — DeepSeek translates AND SEO-optimises the text and
 * fills the field. The result is always editable before saving.
 */
export function AIWriteButton({
  getValue,
  onResult,
  fieldRole,
  defaultLocale = "en",
  targetLocale,
  sourceLocale = "en",
  showLocaleSelector = true,
}: Props) {
  const [internalLocale, setInternalLocale] = useState(defaultLocale);
  const locale = targetLocale ?? internalLocale;
  const [isPending, startTransition] = useTransition();
  const current = useRef({ getValue, locale, onResult });
  useEffect(() => { current.current = { getValue, locale, onResult }; }, [getValue, locale, onResult]);

  function handleClick() {
    const text = getValue().trim();
    if (!text) {
      toast.error("Type some text in the field first, then click AI Write.");
      return;
    }

    startTransition(async () => {
      const result = await aiWriteField(text, locale, sourceLocale, fieldRole);

      if (result.success) {
        if (fieldRole === KARIV_LISTING_ROLE && (current.current.locale !== locale || current.current.getValue().trim() !== text)) {
          toast.error("The listing or writing language changed during generation. Run AI Write again to use your latest edits.");
          return;
        }
        try {
          (fieldRole === KARIV_LISTING_ROLE ? current.current.onResult : onResult)(result.data.text);
        } catch (error) {
          toast.error(error instanceof Error ? error.message : "The generated text could not be applied.");
          return;
        }
        const label = CONTENT_LANGUAGE_OPTIONS.find((o) => o.value === locale)?.label ?? locale;
        const fieldLabel = fieldRole === KARIV_LISTING_ROLE ? "description" : fieldRole.replace(/_/g, " ");
        toast.success(`AI wrote your ${fieldLabel} in ${label}`);
      } else {
        toast.error(result.error ?? "AI Write failed — try again.");
      }
    });
  }

  return (
    <div className="flex items-center gap-1">
      {showLocaleSelector && (
        <Select value={locale} onValueChange={setInternalLocale}>
          <SelectTrigger
            className="h-7 w-28 text-xs"
            aria-label="AI output language"
            title="AI output language (this does not change the store's source language)"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CONTENT_LANGUAGE_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value} className="text-xs">
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-7 px-2 text-xs gap-1 text-primary border-primary/30 hover:bg-primary/5"
        disabled={isPending}
        onClick={handleClick}
      >
        <Wand2 className={`h-3 w-3 ${isPending ? "animate-spin" : ""}`} />
        {isPending ? "Writing…" : "AI Write"}
      </Button>
    </div>
  );
}

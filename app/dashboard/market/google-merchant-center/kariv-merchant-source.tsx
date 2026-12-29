"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Store } from "@/lib/types";
import { checkKarivMerchantSource, saveKarivMerchantSource } from "./source-actions";
import { KarivProductSync } from "./kariv-product-sync";

type SourceStore = Pick<Store, "id" | "google_merchant_id" | "google_merchant_datasource_id">;

export function KarivMerchantSource({ store }: { store: SourceStore }) {
  const [account, setAccount] = useState(store.google_merchant_id ?? "");
  const [source, setSource] = useState(store.google_merchant_datasource_id ?? "");
  const [pending, setPending] = useState<"save" | "check" | null>(null);
  const [notice, setNotice] = useState<{ success: boolean; text: string } | null>(null);
  const configured = !!(store.google_merchant_id && store.google_merchant_datasource_id);
  const changed = account.trim() !== (store.google_merchant_id ?? "") ||
    source.trim() !== (store.google_merchant_datasource_id ?? "");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const check = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "check";
    setPending(check ? "check" : "save");
    setNotice(null);
    try {
      const result = await (check ? checkKarivMerchantSource : saveKarivMerchantSource)(form);
      if (!result.success) {
        setNotice({ success: false, text: result.error });
        return;
      }
      if (!check) {
        setAccount(account.trim());
        setSource(source.trim());
      }
      setNotice({ success: true, text: check
        ? "Connection verified. ECOM can read this primary API data source."
        : account.trim() ? "API settings saved. Check the connection to verify access." : "Saved API IDs removed." });
    } catch {
      setNotice({ success: false, text: "Could not reach ECOM. Refresh the page and try again." });
    } finally {
      setPending(null);
    }
  }

  return (<>
    <Card id="api-data-source" className="mt-6 max-w-3xl scroll-mt-20">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">Google Merchant API</CardTitle>
          <span className="rounded-full bg-muted px-2.5 py-1 text-xs font-medium">
            {changed ? "Unsaved changes" : configured ? "IDs saved" : "No IDs saved"}
          </span>
        </div>
        <p className="text-sm text-muted-foreground">
          In <a className="underline" href="https://merchants.google.com/" target="_blank" rel="noopener noreferrer">Merchant Center</a>,
          open Settings → Data sources and select a primary API product source for 24Kariv.
        </p>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} onChange={() => setNotice(null)} className="space-y-4">
          <input type="hidden" name="store_id" value={store.id} />
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="google_merchant_id">Merchant Center ID</Label>
              <Input id="google_merchant_id" name="google_merchant_id" inputMode="numeric"
                autoComplete="off" placeholder="e.g. 123456789" value={account} disabled={!!pending}
                onChange={(event) => setAccount(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="google_merchant_datasource_id">API Data Source ID</Label>
              <Input id="google_merchant_datasource_id" name="google_merchant_datasource_id" inputMode="numeric"
                autoComplete="off" placeholder="e.g. 104628" value={source} disabled={!!pending}
                onChange={(event) => setSource(event.target.value)} />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" value="save" disabled={!!pending || !changed}>
              {pending === "save" ? "Saving…" : configured && !account.trim() && !source.trim() ? "Remove saved IDs" : "Save API settings"}
            </Button>
            <Button type="submit" value="check" variant="outline" disabled={!!pending || changed || !configured}>
              {pending === "check" ? "Checking…" : "Check connection"}
            </Button>
          </div>
          {notice && <p role={notice.success ? "status" : "alert"}
            className={notice.success ? "text-sm font-medium" : "text-sm text-destructive"}>{notice.text}</p>}
          <p className="text-xs text-muted-foreground">
            Saving IDs or checking the connection leaves products unchanged. Use Product sync below to send eligible watches.
          </p>
        </form>
      </CardContent>
    </Card>
    {configured && !changed && <KarivProductSync key={account + "/" + source}
      storeId={store.id} account={account.trim()} source={source.trim()} />}
  </>);
}

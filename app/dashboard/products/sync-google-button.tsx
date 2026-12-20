"use client";

import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMerchantSync } from "./bulk-sync-button";

export function SyncGoogleButton({ productId }: { productId: string }) {
  const sync = useMerchantSync();
  if (!sync) return null;
  return (
    <Button type="button" variant="ghost" size="icon"
      disabled={sync.disabled || sync.running}
      aria-label="Sync to Google Merchant"
      title={sync.disabled ? "Complete Google Merchant Center setup first" : "Sync to Google Merchant"}
      onClick={() => sync.start([productId])}>
      <RefreshCw className="size-4" />
    </Button>
  );
}

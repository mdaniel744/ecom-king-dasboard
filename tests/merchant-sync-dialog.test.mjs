import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { createElement, act } from "react";
import * as queue from "../lib/merchant-sync-queue.ts";

const require = createRequire(import.meta.url);
function loadDialog(submit, router) {
  const file = new URL("../app/dashboard/products/bulk-sync-button.tsx", import.meta.url);
  const source = ts.transpileModule(readFileSync(file, "utf8"), {
    fileName: file.pathname,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  compileFunction(source, ["module", "exports", "require"])(module, module.exports, name => {
    if (name === "next/navigation") return { useRouter: () => router };
    if (name === "lucide-react") return { RefreshCw: "svg" };
    if (name === "./actions") return { syncAllProductsToGoogle: submit };
    if (name === "@/lib/merchant-sync-queue") return queue;
    if (name === "@/components/ui/button") return { Button: "button" };
    if (name === "@/components/ui/dialog") return {
      Dialog: ({ open, children }) => open ? children : null,
      DialogContent: "div", DialogTitle: "h2", DialogDescription: "p", DialogHeader: "header",
    };
    return require(name);
  });
  return module.exports;
}

test("a dropped group displays an inline error and retry submits only pending products", async () => {
  const { JSDOM } = createRequire(import.meta.resolve("isomorphic-dompurify"))("jsdom");
  const dom = new JSDOM("<main></main>");
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = await import("react-dom/client");
  const container = document.querySelector("main");
  const root = createRoot(container);
  const calls = [];
  let refreshes = 0;
  const { MerchantSyncProvider, BulkSyncButton } = loadDialog(async input => {
    calls.push(input);
    if (calls.length === 2) throw new TypeError("Failed to fetch");
    return { kind: "processed", results: input.productIds.map(productId => ({
      productId, name: productId, status: "synced",
    })) };
  }, { refresh() { refreshes++; } });
  const button = text => [...container.querySelectorAll("button")].find(item => item.textContent.includes(text));
  try {
    await act(async () => root.render(createElement(MerchantSyncProvider, { mode: "api" },
      createElement(BulkSyncButton, { productIds: ["a", "b", "c", "d", "e", "f", "g"] }))));
    await act(async () => button("Sync All").click());
    assert.match(container.querySelector('[role="alert"]').textContent, /could not be confirmed/);
    assert.match(container.textContent, /5 of 7 products processed/);
    assert.equal(refreshes, 1);
    await act(async () => button("Retry 2 remaining").click());
    assert.deepEqual(calls.map(call => call.productIds), [["a", "b", "c", "d", "e"], ["f", "g"], ["f", "g"]]);
    assert.equal(container.querySelector('[role="alert"]'), null);
    assert.match(container.textContent, /2 submitted/);
    assert.equal(refreshes, 2);
    await act(async () => button("Close").click());
    assert.equal(button("Sync All").disabled, false);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});

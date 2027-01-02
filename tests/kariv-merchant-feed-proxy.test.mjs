import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { KARIV_GLAMOUR_STORE_ID } from "../lib/tenant-ids.js";

test("only anonymous reads of Kariv's exact Google and Meta feed paths bypass Clerk", async () => {
  const source = readFileSync(new URL("../proxy.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const dependencies = {
    "@clerk/nextjs/server": {
      createRouteMatcher: () => () => false,
      clerkMiddleware: () => () => "through Clerk",
    },
    "next/server": { NextResponse: { next: () => "feed" } },
    "@/lib/tenant-ids": { KARIV_GLAMOUR_STORE_ID },
  };
  const mod = { exports: {} };
  compileFunction(compiled, ["require", "module", "exports"])(name => dependencies[name], mod, mod.exports);
  const call = (method, pathname) => mod.exports.default({ method, nextUrl: { pathname } }, {});
  for (const file of ["google.xml", "meta.xml", "meta.csv"]) {
    const route = "/api/feeds/" + KARIV_GLAMOUR_STORE_ID + "/" + file;
    for (const method of ["GET", "HEAD"]) assert.equal(call(method, route), "feed");
    for (const path of ["/dashboard", "/api/feeds/another-store/" + file, route + "/admin"]) {
      assert.equal(call("GET", path), "through Clerk");
    }
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      assert.equal(call(method, route), "through Clerk");
    }
  }
});

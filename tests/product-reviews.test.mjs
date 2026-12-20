import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
const require = createRequire(import.meta.url);
const ts = require("typescript");

function load(path, mocks, fetch, env = {}) {
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  compileFunction(code, ["exports", "require", "process", "fetch"])(
    exports,
    name => name === "server-only" ? {} : mocks[name] ?? require(name),
    { env },
    fetch,
  );
  return exports;
}

const storeId = "1359cfac-a36c-4e62-ba46-2aae88164181";
const review = {
  id: randomUUID(), status: "pending", slug: "test-item", sku: "SKUTEST",
  name: "Reviewer", email: "test@example.invalid", rating: 3, verified: false,
  created: Date.now(), comment: "Test review", productPath: "/products/test-item", productName: "Test item"
};
const env = { NEXT_PUBLIC_SUPABASE_URL: "https://wizrktgdocaemfkzlkxp.supabase.co", SUPABASE_SERVICE_ROLE_KEY: randomUUID() };

test("ECOM loads all pages only for the bound store using a separate credential", async () => {
  const calls = [];
  const api = load("../lib/product-reviews.ts", {}, async (url, init) => {
    assert.equal(url, "https://www.apexrelaysports.com/api/ecom/reviews");
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
    assert(!JSON.stringify(init).includes(env.SUPABASE_SERVICE_ROLE_KEY));
    assert.match(init.headers.Authorization, /^Bearer [A-Za-z0-9_-]{43}$/);
    const body = JSON.parse(init.body);
    calls.push(body);
    if (body.op === "health") return Response.json({ready:true});
    return Response.json({ reviews: [body.after ? {...review, id: randomUUID()} : review], after:body.after ? null : review.id });
  }, env);
  assert.deepEqual(await api.listReviews(randomUUID()), []);
  await assert.rejects(api.changeReview(randomUUID(), {id:review.id,status:"deleted",expected:"approved"}));
  assert.equal(calls.length,0);
  assert.equal((await api.listReviews(storeId)).length,2);
  assert.equal(await api.reviewConnectionReady(),true);
  assert.deepEqual(calls,[{op:"list",storeId},{op:"list",after:review.id,storeId},{op:"health",storeId}]);
});
test("moderation rechecks membership, validates inputs and reports stale decisions", async () => {
  let current=randomUUID();
  const sent=[];
  const api=load("../lib/product-reviews.ts", {}, async (_, init) => {
    const body=JSON.parse(init.body);
    sent.push(body);
    return body.expected==="rejected" ? new Response(null,{status:409}) : Response.json({ok:true});
  }, env);
  const {moderateProductReview: act}=load("../app/dashboard/product-reviews/actions.ts", {
    "@/lib/get-current-store": {getCurrentStore:async()=>({id:current})},
    "@/lib/product-reviews": api,
    "next/cache": {revalidatePath:path=>assert.equal(path,"/dashboard/product-reviews")},
  });
  assert.equal((await act(review.id,"approved","pending")).ok,false);
  current=storeId;
  assert.equal((await act("bad-id","approved","pending")).ok,false);
  assert.equal((await act(review.id,"made-up","pending")).ok,false);
  assert.equal(sent.length,0);
  for(const status of ["approved","rejected","deleted"]) {
    assert.equal((await act(review.id,status,"pending")).ok,true);
    assert.deepEqual(sent.at(-1),{op:"moderate",storeId,id:review.id,expected:"pending",status});
  }
  assert.equal((await act(review.id,"approved","rejected")).ok,false);
});

import assert from "node:assert/strict";
import test from "node:test";
import { KarivMerchantRemoteError, readKarivProducts, sendKarivInput } from "../lib/kariv-merchant-remote.ts";

const account = "123";
const base = "https://merchantapi.googleapis.com/products/v1/accounts/123";
const source = "accounts/123/dataSources/456";
const other = "accounts/123/dataSources/789";
const input = { offerId: "watch", contentLanguage: "de", feedLabel: "DE", productAttributes: { title: "Uhr" } };
function row(id, dataSource = source) {
  return { ...input, offerId: id, name: "accounts/123/products/de~DE~" + id, dataSource };
}

function fake(...pages) {
  const calls = [];
  return {
    calls,
    async request(options) {
      calls.push(options);
      if (pages.length === 0) throw new Error("Unexpected request");
      const data = pages.shift();
      if (data instanceof Error) throw data;
      return { data };
    },
  };
}

test("reads each page and retains same-ID conflicts from another primary source", async () => {
  const client = fake(
    { products: [row("watch", other)], nextPageToken: "first+/=" },
    { nextPageToken: "second&=" },
    { products: [
      { ...row("watch"), contentLanguage: "en", name: "accounts/123/products/en~DE~watch" },
      { ...row("watch"), feedLabel: "AT", name: "accounts/123/products/de~AT~watch" },
      { ...row("watch"), legacyLocal: true, name: "accounts/123/products/local~de~DE~watch" },
      { ...row("ready"), legacyLocal: false },
    ] },
  );
  const map = await readKarivProducts(client, account);
  assert.deepEqual([...map], [
    ["watch", { dataSource: other, name: row("watch").name }],
    ["ready", { dataSource: source, name: row("ready").name }],
  ]);
  assert.equal(client.calls.length, 3);
  for (const [i, call] of client.calls.entries()) {
    const url = new URL(call.url);
    assert.equal(url.origin + url.pathname, base + "/products");
    assert.equal(call.method, "GET");
    assert.equal(call.retry, false);
    assert.ok(call.timeout > 0);
    assert.equal(url.searchParams.get("pageSize"), "1000");
    assert.equal(url.searchParams.get("pageToken"), [null, "first+/=", "second&="][i]);
    assert.equal(url.searchParams.get("fields"), "nextPageToken,products(name,offerId,contentLanguage,feedLabel,legacyLocal,dataSource)");
  }
});

test("accepts Google's omitted empty array but rejects malformed or oversized lists and incomplete rows", async () => {
  for (const page of [{}, { products: [] }]) assert.equal((await readKarivProducts(fake(page), account)).size, 0);
  for (const bad of [null, [], "", { error: {} }, { products: null }, { products: {} },
    { products: Array(1001).fill(row("item")) }, { products: [null] }]) {
    await assert.rejects(readKarivProducts(fake(bad), account), KarivMerchantRemoteError);
  }
  for (const change of [
    { offerId: "" }, { offerId: 10 }, { contentLanguage: null }, { feedLabel: undefined }, { legacyLocal: "false" },
    { name: "accounts/124/products/de~DE~watch" }, { name: "accounts/123/products/de~DE~other" },
    { dataSource: undefined }, { dataSource: "accounts/1234/dataSources/456" }, { dataSource: source + "/other" },
    { dataSource: "accounts/123/dataSources/0456" }, { dataSource: "456" },
  ]) {
    await assert.rejects(readKarivProducts(fake({ products: [{ ...row("watch"), ...change }] }), account),
      KarivMerchantRemoteError);
  }
});

test("duplicate German products and invalid or never-ending pagination discard the whole snapshot", async () => {
  const first = { products: [row("watch")], nextPageToken: "next" };
  for (const src of [source, other]) {
    await assert.rejects(readKarivProducts(fake(first, { products: [row("watch", src)] }), account), /duplicate/);
  }
  for (const token of [null, false, 4, "", " ", "next", "A".repeat(9000)]) {
    await assert.rejects(readKarivProducts(fake(first, { products: [], nextPageToken: token }), account), /token/);
  }
  const endless = fake(...Array.from({ length: 100 }, (_, i) => ({ nextPageToken: String(i) })));
  await assert.rejects(readKarivProducts(endless, account), /limits/);
  assert.equal(endless.calls.length, 50);
});

test("submits one online German input without retries and requires matching confirmation", async () => {
  const client = fake({ offerId: "watch", contentLanguage: "de", feedLabel: "DE" });
  await sendKarivInput(client, account, source, input);
  assert.equal(client.calls.length, 1);
  const [call] = client.calls;
  assert.equal(call.method, "POST");
  assert.equal(call.url, base + "/productInputs:insert?dataSource=accounts%2F123%2FdataSources%2F456");
  assert.equal(call.retry, false);
  assert.equal(call.maxRedirects, 0);
  assert.ok(call.timeout > 0);
  assert.deepEqual(call.data, input);
  for (const bad of [null, {}, { ...input, offerId: "other" }, { ...input, contentLanguage: "en" },
    { ...input, feedLabel: "AT" }, { ...input, legacyLocal: true }]) {
    const refused = fake(bad);
    await assert.rejects(sendKarivInput(refused, account, source, input), /did not confirm/);
    assert.equal(refused.calls.length, 1);
  }
});

test("rejects foreign sources, invalid accounts and wrong offer scope before any request", async () => {
  const client = fake();
  for (const bad of ["", "123/", "123?test=1", "0123", "accounts/123"]) {
    await assert.rejects(readKarivProducts(client, bad), KarivMerchantRemoteError);
    await assert.rejects(sendKarivInput(client, bad, source, input), KarivMerchantRemoteError);
  }
  for (const bad of ["456", "accounts/124/dataSources/456", source + "?x", source + "/"]) {
    await assert.rejects(sendKarivInput(client, account, bad, input), KarivMerchantRemoteError);
  }
  for (const change of [{ contentLanguage: "cs" }, { offerId: "" }, { feedLabel: "CZ" }, { legacyLocal: true }]) {
    await assert.rejects(sendKarivInput(client, account, source, { ...input, ...change }), KarivMerchantRemoteError);
  }
  assert.equal(client.calls.length, 0);
});

test("Google errors preserve HTTP status without exposing client internals or retrying writes", async () => {
  for (const status of [400, 401, 403, 404, 429, 500, undefined]) {
    const error = Object.assign(new Error("private client details"), { response: { status } });
    const client = fake(error, error);
    const safe = e => e instanceof KarivMerchantRemoteError && e.status === status && !e.message.includes("private");
    await assert.rejects(readKarivProducts(client, account), safe);
    await assert.rejects(sendKarivInput(client, account, source, input), safe);
    assert.deepEqual(client.calls.map(call => call.method), ["GET", "POST"]);
  }
});

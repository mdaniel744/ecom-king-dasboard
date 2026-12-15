import test from "node:test";
import assert from "node:assert/strict";
import { compileFunction } from "node:vm";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import { z } from "zod";
import * as listing from "../lib/kariv-listing-copy.ts";

const { JSDOM } = createRequire(import.meta.resolve("isomorphic-dompurify"))("jsdom");
const document = new JSDOM("").window.document;
const sections = '<h2>Highlights</h2><ul><li>Original buckle</li></ul><h2>Specifications</h2><table><tbody><tr><th>Reference</th><td>145.012</td></tr></tbody></table><h2>Questions</h2><p>See the <a href="/en/omega/speedmaster">Speedmaster collection</a>.</p>';
const original = '<h2>This example</h2><p>I wore the watch on a leather strap. The steel buckle is still in the box.</p>' + sections;

test("rewrites the opening and retains quick-review markup, original links and specifications", () => {
  const source = listing.prepareKarivListing(document, original);
  assert.equal(source.original, "I wore the watch on a leather strap. The steel buckle is still in the box.");
  const text = JSON.stringify({ paragraphs: ["I kept the original buckle when I changed the strap."], sectionTranslations: null });
  assert.equal(listing.applyKarivListingResult(document, original, text, "en"), "<p>I kept the original buckle when I changed the strap.</p>" + sections.replace("/en/omega/", "/omega/"));
});

test("a language switch translates text nodes and localizes Kariv links without rebuilding tables or attributes", () => {
  const head = '<h2>Dieses Exemplar</h2><p>Am Band ist eine kurze Schramme zu sehen.</p>';
  const body = '<h2>Details</h2><p>Farbe: <strong>Blau</strong>. <a href="https://24kariv.com/de/shop">Vergleichen</a><a href="https://example.com/de/watch">Quelle</a></p>';
  const result = { paragraphs: ["The band has a short scratch."], sectionTranslations: ["Details", "Colour:", "Blue", ".", "Compare", "Source"] };
  assert.equal(listing.applyKarivListingResult(document, head + body, JSON.stringify(result), "en"), '<p>The band has a short scratch.</p><h2>Details</h2><p>Colour: <strong>Blue</strong>. <a href="/shop">Compare</a><a href="https://example.com/de/watch">Source</a></p>');
  assert.throws(() => listing.applyKarivListingResult(document, head + body, JSON.stringify({ ...result, sectionTranslations: ["missing texts"] }), "en"));
  assert.throws(() => listing.readKarivListingResult(JSON.stringify({ paragraphs: ["<script>alert(1)</script>"], sectionTranslations: null }), []));
  assert.throws(() => listing.readKarivListingResult(JSON.stringify({ paragraphs: ["Nabízený exemplář"], sectionTranslations: null }), []));
  assert.throws(() => listing.readKarivListingResult(JSON.stringify({ paragraphs: ["The dealer describes a silver dial."], sectionTranslations: null }), []));
  assert.throws(() => listing.readKarivListingResult(JSON.stringify({ paragraphs: ["A steel case."], sectionTranslations: ["40 mm"] }), ["37 mm"]));
});

test("numeric comparison titles and source links in a dealer's original HTML are retained", () => {
  const html = '<p>I bought mine in 2018.</p><p>See <a href="/en/tag-heuer">our other watches</a>.</p><h3>This example in 2020</h3><p>The bezel was replaced.</p>';
  const data = listing.prepareKarivListing(document, html);
  assert.equal(data.original, "I bought mine in 2018.");
  assert.deepEqual(data.sectionTexts, ["See", "our other watches", ".", "This example in 2020", "The bezel was replaced."]);
});

function writer(storeId, answers) {
  const calls = [];
  const deps = {
    zod: { z }, "@/lib/tenant-ids": { KARIV_GLAMOUR_STORE_ID: "kariv" }, "@/lib/get-current-store": { getCurrentStore: async () => ({ id: storeId }) },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "user" }) }, "@/lib/rate-limit": { checkRateLimit: () => true },
    "@/lib/validation": { validate: (schema, data) => schema.parse(data) }, "@/lib/gmc-description-policy": {}, "@/lib/product-description-writing": {},
    "@/lib/action-result": { ok: data => ({ success: true, data }), toActionResult: err => ({ success: false, error: err.message }) },
    "@/lib/kariv-listing-copy": listing,
  };
  const src = readFileSync(new URL("../lib/ai-write.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  const fetch = async (_, options) => {
    calls.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(answers.shift()) } }] }) };
  };
  compileFunction(compiled, ["require", "module", "exports", "fetch", "process"])(k => deps[k], module, module.exports, fetch, { env: { DEEPSEEK_API_KEY: "test" } });
  return { calls, write: module.exports.aiWriteField };
}

test("the server action checks tenant and section count and requests a corrected structured draft once", async () => {
  const { original: prose, sectionTexts } = listing.prepareKarivListing(document, original);
  const source = JSON.stringify({ original: prose, facts: "Reference: 145.012", sectionTexts });
  const response = { paragraphs: ["My original buckle comes with the watch."], sectionTranslations: null };
  const action = writer("kariv", [{ ...response, sectionTranslations: ["wrong number"] }, response]);
  const saved = await action.write(source, "en", "auto", listing.KARIV_LISTING_ROLE);
  assert.equal(saved.success, true);
  assert.equal(action.calls.length, 2);
  assert.match(action.calls[0].messages[0].content, /dealer's own original text/);
  assert.doesNotMatch(action.calls[0].messages[0].content, /conversion copywriter|SEO-rewrite/);
  assert.deepEqual(action.calls[0].response_format, { type: "json_object" });
  assert.equal(JSON.parse(action.calls[0].messages[1].content).original, prose);
  assert.match(action.calls[0].messages[0].content, /condition marks/);
  assert.equal(listing.applyKarivListingResult(document, original, saved.data.text, "en"), "<p>My original buckle comes with the watch.</p>" + sections.replace("/en/omega/", "/omega/"));
  const other = writer("other", []);
  assert.equal((await other.write(source, "en", "auto", listing.KARIV_LISTING_ROLE)).success, false);
  assert.equal(other.calls.length, 0);
});

test("Kariv normalizes old language paths without creating network paths or changing external references", () => {
  const html = '<p>Mine.</p><p><a href="/de//other.example">A</a><a href="https://external.example/en/shop">B</a><a href="https://www.24kariv.com/cs/shop?page=2#brand">C</a></p>';
  const result = listing.applyKarivListingResult(document, html, JSON.stringify({ paragraphs: ["Mine."], sectionTranslations: null }), "de");
  assert.match(result, /href="\/other.example"/);
  assert.match(result, /href="https:\/\/external.example\/en\/shop"/);
  assert.match(result, /href="\/shop\?page=2#brand"/);
});

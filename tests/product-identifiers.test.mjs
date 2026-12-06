import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { KARIV_GLAMOUR_STORE_ID } from "../lib/tenant-ids.js";
import { getKarivMerchantIdentifiers, isValidMerchantGtin, resolveProductMpn } from "../lib/product-identifiers.ts";

test("an explicit MPN takes priority over the reference number", () => {
  assert.equal(
    resolveProductMpn({ mpn: "MPN-900", reference_number: "REF-100" }),
    "MPN-900"
  );
});

test("the product reference number becomes the Google MPN when MPN is empty", () => {
  assert.equal(resolveProductMpn({ mpn: null, reference_number: "REF-100" }), "REF-100");
});

test("identifier whitespace is normalized and blank values remain absent", () => {
  assert.equal(resolveProductMpn({ mpn: "  ", reference_number: " REF-100 " }), "REF-100");
  assert.equal(resolveProductMpn({ mpn: " ", reference_number: null }), null);
});

test("Kariv validates the check digit and GS1 prefixes without losing leading zeroes", () => {
  for (const code of ["96385074", "036000291452", "4006381333931", "10036000291459"]) {
    assert.equal(isValidMerchantGtin(code), true, code);
    assert.equal(getKarivMerchantIdentifiers({ gtin: code }).gtin, code);
  }
  for (const body of ["020000000001", "040000000001", "200000000001", "050000000001", "980000000001", "990000000001", "40000000001", "1040000000001"]) {
    const sum = [...body].reverse().reduce((total, digit, i) => total + Number(digit) * (i % 2 ? 1 : 3), 0);
    const gtin = body + (10 - sum % 10) % 10;
    assert.equal(isValidMerchantGtin(gtin), false, gtin);
  }
  for (const bad of [null, 96385074, "", "00000000", "4006381333932", "4006381333931 ", "9638-5074"]) {
    assert.equal(isValidMerchantGtin(bad), false);
  }
});

test("Kariv preserves documented references but excludes unsupported generator output and placeholders", () => {
  const resolve = (mpn, reference_number) => getKarivMerchantIdentifiers({ mpn, reference_number, brand: "TUDOR" });
  assert.deepEqual(resolve("TUD-1926BLUE-AB12", "91350-0005"), { gtin: null, mpn: "91350-0005", identifierExists: "yes" });
  assert.equal(resolve("91350-0005", "91350-0005").mpn, "91350-0005");
  assert.equal(resolve("M91350-0005", null).mpn, "M91350-0005");
  assert.equal(resolve("MPN-ABCD", "MPN-ABCD").mpn, "MPN-ABCD");
  assert.deepEqual(resolve("MPN-ABCD", null), { gtin: null, mpn: null, identifierExists: null });
  assert.equal(resolve("manufacturer-code", "91350-0005").mpn, "manufacturer-code");
  for (const invalid of [" N/A ", "not specified", "unbekannt", "???", "placeholder", "<script>", "X".repeat(71)]) {
    assert.deepEqual(resolve(invalid, null), { gtin: null, mpn: null, identifierExists: null });
  }
});

test("the server action blocks Kariv's former MPN generator using the signed-in store", async () => {
  const source = readFileSync(new URL("../app/dashboard/products/generate-mpn-action.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  let storeId = KARIV_GLAMOUR_STORE_ID;
  const dependencies = {
    crypto: { randomBytes() { assert.fail("Unexpected random identifier"); } },
    "@/lib/get-current-store": { getCurrentStore: async () => ({ id: storeId }) },
    "@/lib/tenant-ids": { KARIV_GLAMOUR_STORE_ID },
  };
  const actions = {};
  compileFunction(compiled, ["require", "exports", "process", "fetch"])(
    (key) => dependencies[key], actions, { env: {} }, () => assert.fail("Unexpected network request"),
  );
  const result = await actions.generateMpn("Tudor 1926", "Tudor", "Watches");
  assert.equal(result.mpn, null);
  assert.match(result.error, /manufacturer/);
  storeId = "another-store";
  assert.match((await actions.generateMpn("Example", null, null)).error, /API key/);
});

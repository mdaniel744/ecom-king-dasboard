import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import { JWT } from "google-auth-library";
import ts from "typescript";

const account = "merchant-sync@ecom-king-500706.iam.gserviceaccount.com";
const project = "ecom-king-500707";
const sites = "https://www.googleapis.com/webmasters/v3/sites";
const inspection = "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect";
const analytics = "https://analyticsdata.googleapis.com/v1beta/properties/1:runReport";
const property = "sc-domain:24kariv.com";
const fakeKey = email => JSON.stringify({ client_email: email, private_key: "unused-offline-key" });

function compile(name) {
  const source = readFileSync(new URL("../lib/seo/" + name + ".ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  return compileFunction(outputText, ["exports", "require", "process"]);
}
const loadGoogle = compile("google");
const loadSearch = compile("search");

function offline({ fallback = account, dedicated, error } = {}) {
  const calls = [];
  // Exercise the real JWT client's header handling, replacing only the token and network.
  class OfflineJWT extends JWT {
    constructor(options) {
      super(options);
      this.setCredentials({ access_token: "offline", expiry_date: Date.now() + 3_600_000 });
      this.transporter.request = async config => {
        const { url, headers } = config;
        calls.push({ url, project: headers.get("x-goog-user-project"), email: this.email });
        if (error) throw Object.assign(new Error("private response"), {
          response: { config, status: 403, data: { error } },
        });
        if (url === sites) return { data: { siteEntry: [{ siteUrl: property, permissionLevel: "siteRestrictedUser" }] } };
        if (url === inspection) return { data: { inspectionResult: { indexStatusResult: { verdict: "PASS" } } } };
        return { data: {} };
      };
    }
  }
  const google = {}, search = {};
  const env = { GOOGLE_MERCHANT_SERVICE_ACCOUNT_KEY: fakeKey(fallback), KARIV_SEO_SERVICE_ACCOUNT_KEY: dedicated };
  const deps = { "server-only": {}, "google-auth-library": { JWT: OfflineJWT }, "./google": google };
  loadGoogle(google, name => deps[name], { env });
  loadSearch(search, name => deps[name], { env });
  return { google, search, calls };
}

test("Kariv sends the quota project to both Google Search Console hosts and leaves Analytics alone", async () => {
  const { google, search, calls } = offline();
  assert.deepEqual(google.reportingInfo(), { email: account, searchQuotaProject: project });
  await search.loadSearch("2026-12-01", "2026-12-02");
  const [result] = await search.inspectPages(property, ["https://24kariv.com/"]);
  assert.equal(result.verdict, "PASS");
  await google.googleRequest("analytics", analytics, {});
  const site = sites + "/" + encodeURIComponent(property);
  assert.deepEqual(calls, [
    ...[sites, site + "/searchAnalytics/query", site + "/sitemaps", inspection]
      .map(url => ({ url, email: account, project })),
    { url: analytics, email: account, project: null },
  ]);
});

test("dedicated credentials and other fallback accounts keep their own default project", async () => {
  const other = "seo@standalone.iam.gserviceaccount.com";
  for (const [options, email, expected] of [
    [{ dedicated: fakeKey(account) }, account, "ecom-king-500706"],
    [{ dedicated: Buffer.from(fakeKey(other)).toString("base64") }, other, "standalone"],
    [{ fallback: other }, other, "standalone"],
  ]) {
    const { google, calls } = offline(options);
    assert.deepEqual(google.reportingInfo(), { email, searchQuotaProject: expected });
    await google.googleRequest("search", sites);
    assert.deepEqual(calls, [{ url: sites, email, project: null }]);
  }
});

test("distinguishes quota project refusals, disabled services and property denials without leaking responses", async () => {
  for (const [error, expected] of [
    [{ details: [{ reason: "USER_PROJECT_DENIED" }] }, "project_denied"],
    [{ details: [{ metadata: { permission: "serviceusage.services.use" } }] }, "project_denied"],
    [{ message: "Caller does not have required permission to use project ecom-king-500707." }, "project_denied"],
    [{ details: [{ reason: "SERVICE_DISABLED" }] }, "disabled"],
    [{ errors: [{ reason: "accessNotConfigured" }] }, "disabled"],
    [{ message: "Insufficient permission for site 24kariv.com" }, "google"],
  ]) {
    const { google } = offline({ error });
    await assert.rejects(google.googleRequest("search", sites), err => {
      assert.equal(err.message, "Google reporting request failed.");
      assert.deepEqual({ ...err }, { status: 403, code: expected });
      return true;
    });
  }
});

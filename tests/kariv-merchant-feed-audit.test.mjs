import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const run = promisify(execFile);
const script = fileURLToPath(new URL("../scripts/audit-merchant-feed-languages.mjs", import.meta.url));
const link = "https://24kariv.com/product/meine-uhr";
const sellerTag = "<m:external_seller_id>kariv-" + "a".repeat(43) + "</m:external_seller_id>";
const item = '<item><m:id>watch&amp;band</m:id><m:title>A &amp; B</m:title>' +
  '<m:description><![CDATA[Armbanduhr mit <item><m:id>watch&band</m:id></item>]]></m:description>' +
  sellerTag +
  '<m:price>100.00 EUR</m:price><m:availability>in_stock</m:availability>' +
  '<m:color>Blau</m:color><m:gender>unisex</m:gender><m:age_group>adult</m:age_group>' +
  '<m:link>' + link + '</m:link><m:canonical_link>' + link + '</m:canonical_link></item>';
const feed = (items) => '<rss xmlns:m="http://base.google.com/ns/1.0"><channel><link>https://24kariv.com/</link><language>de</language>' + items + '</channel></rss>';
const localized = (xml, locale) => locale === "de" ? xml : xml
  .replace("<language>de</language>", "<language>" + locale + "</language>")
  .replace("https://24kariv.com/</link>", "https://24kariv.com/" + locale + "</link>")
  .replaceAll("/product/", "/" + locale + "/product/")
  .replaceAll("Blau", { en: "Blue", fr: "Bleu", cs: "Modrá", es: "Azul" }[locale]);

test("public verifier parses real XML and fails invalid offers and additional country feeds", async (t) => {
  let xml = feed(item);
  let allMarkets = false;
  let frenchOverride;
  const server = createServer((req, res) => {
    const params = new URL(req.url, "http://localhost").searchParams;
    const locale = params.get("locale") ?? "de";
    const supported = (params.get("market") ?? "DE") === "DE" && ["de","en","cs","fr","es"].includes(locale)
      && params.getAll("locale").length <= 1 && params.getAll("market").length <= 1;
    if (!supported && !allMarkets) {
      res.writeHead(400, { "Content-Type": "text/plain" }).end("Unsupported market/language");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/xml", "Content-Language": locale })
      .end(locale === "fr" && frenchOverride ? frenchOverride : localized(xml, locale));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const args = [script, "--verify", "--base=http://127.0.0.1:" + server.address().port];
  const verify = (mode = "standard") => run(process.execPath, args, { env: { ...process.env, KARIV_GMC_ACCOUNT_MODE: mode } });
  const { stdout } = await verify();
  const reports = stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(reports[0].uniqueIds, 1);
  assert.deepEqual(reports.filter(row => row.status === 200).map(row => new URL(row.url).searchParams.get("locale")),
    ["de", "en", "cs", "fr", "es", null]);
  assert.ok(reports.filter(row => row.status !== 200).every(row => row.status === 400 && row.valid));
  await assert.rejects(verify("single-seller"), error => error.code === 1 && /unexpected seller ID/.test(error.stdout));
  xml = feed(item.replace(sellerTag, ""));
  await verify("single-seller");
  for (const mode of ["standard", "multi-seller", "unconfirmed", ""]) {
    await assert.rejects(verify(mode), error => error.code === 1 && /lacks a seller ID/.test(error.stdout));
  }
  const markedTitle = "<m:structured_title><m:digital_source_type>trained_algorithmic_media</m:digital_source_type>" +
    "<m:content>A &amp; B</m:content></m:structured_title>";
  const structuredItem = item.replace("<m:title>A &amp; B</m:title>", markedTitle)
    .replace("<m:description>", "<m:structured_description><m:content>")
    .replace("</m:description>", "</m:content><m:digital_source_type>trained_algorithmic_media</m:digital_source_type></m:structured_description>");
  xml = feed(structuredItem);
  await verify();

  for (const [badXml, diagnostic] of [
    [feed(item + item), /duplicate g:id/],
    [feed(item.replace(sellerTag, "<m:external_seller_id>private-dealer</m:external_seller_id>")), /invalid seller ID/],
    [feed(item.replace("<m:age_group>adult</m:age_group>", "")), /required watch attributes/],
    [feed(item.replace("<m:color>", "<m:gtin>wrong</m:gtin><m:color>")), /invalid GTIN/],
    [feed(structuredItem.replace(markedTitle, markedTitle + "<m:title>A</m:title>")), /duplicate title/],
    [feed(structuredItem.replace("trained_algorithmic_media", "wrong")), /invalid title digital source/],
    [feed(item.replace("<m:id>watch&amp;band</m:id>", "<id>wrong namespace</id>")), /missing or duplicate g:id/],
    [feed(item.replaceAll("/product/", "/de/product/")), /invalid German product/],
    [feed(""), /feed is empty/],
    [feed(item).replace("</channel>", ""), /close tag/],
  ]) {
    xml = badXml;
    await assert.rejects(verify(), (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stdout + error.stderr, diagnostic);
      return true;
    });
  }
  xml = feed(item);
  const french = localized(xml, "fr");
  for (const [invalid, diagnostic] of [
    [french.replace("<language>fr", "<language>de"), /Expected one French RSS/],
    [french.replace("/fr</link>", "/fr/</link>"), /Incorrect French homepage link/],
    [french.replaceAll("/fr/product/", "/product/"), /invalid French product/],
    [french.replaceAll("meine-uhr", "ma-montre"), /different product slug/],
    [french.replace("100.00 EUR", "101.00 EUR"), /differs from the German feed for price/],
    [french.replace("100.00 EUR", "100.00 USD"), /invalid EUR price/],
    [french.replace("<m:price>", "<m:sale_price>999.00 EUR</m:sale_price><m:price>"), /invalid EUR sale price/],
    [french.replace(sellerTag, sellerTag.replace("a".repeat(43), "b".repeat(43))), /differs from the German feed for external_seller_id/],
    [french.replace("watch&amp;band", "other"), /absent from the German feed/],
  ]) {
    frenchOverride = invalid;
    await assert.rejects(verify(), error => error.code === 1 && diagnostic.test(error.stdout));
  }
  xml = feed(item + item.replace("watch&amp;band", "other").replaceAll("meine-uhr", "zweite-uhr"));
  frenchOverride = french;
  const partial = await verify();
  assert.match(partial.stdout, /other is missing from the French feed/);
  frenchOverride = undefined;
  xml = feed(item);
  allMarkets = true;
  await assert.rejects(verify(), { code: 1 });
});

test("the shared build is independent of Kariv's optional invoice readiness check", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
  assert.equal(scripts.build, "next build --webpack");
  assert.equal(scripts.prebuild, undefined);
});

test("invoice checkout preview reports lost offers without blocking a dashboard release", async (t) => {
  const project = "https://wizrktgdocaemfkzlkxp.supabase.co";
  const store = "7efd71bc-0287-4f40-8a2f-1de330c49522";
  let rpcInstalled = false;
  let stock = true;
  let published = feed(item);
  let feedRequests = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/api/feeds/")) {
      feedRequests++;
      return res.writeHead(200, { "Content-Type": "application/xml" }).end(published);
    }
    let data = [];
    const endpoint = url.pathname.split("/").pop();
    if (endpoint === "kariv_invoice_checkout_ready_dealers" && !rpcInstalled) {
      return res.writeHead(404, { "Content-Type": "application/json" }).end('{"code":"PGRST202","message":"missing RPC"}');
    }
    if (endpoint === "stores") data = { owner_user_id: "owner" };
    if (endpoint === "products" && stock && !url.searchParams.has("id")) {
      data = [{ id: "watch", store_id: store, dealer_id: "dealer", status: "active", stock_quantity: 1 }];
    }
    if (endpoint === "dealer_applications") {
      data = [{ id: "application", dealer_user_id: "dealer", status: "approved", company_name: "Uhrenhaus", created_at: "2026-12-01T00:00:00Z" }];
    }
    const count = Array.isArray(data) ? data.length : 1;
    res.writeHead(200, { "Content-Type": "application/json", "Content-Range": count ? "0-0/1" : "*/0" }).end(JSON.stringify(data));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const local = "http://127.0.0.1:" + server.address().port;
  const redirect = `const raw=globalThis.fetch; globalThis.fetch=(input, options) => {
    const url = new URL(input.url ?? input);
    if (url.origin === ${JSON.stringify(project)}) return raw(${JSON.stringify(local)} + url.pathname + url.search, options);
    if (url.origin === ${JSON.stringify(local)}) return raw(input, options);
    throw new Error("Unexpected network request");
  };`;
  const args = ["--import", "data:text/javascript," + encodeURIComponent(redirect), script, "--invoice-rollout", "--base=" + local];
  const verify = (url) => run(process.execPath, args, { env: {
    ...process.env, NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: "fixture-only", LOCAL_DEMO_MODE: "false",
  } });
  await assert.rejects(verify(local), (error) => /requires the production Kariv project/.test(error.stderr));
  await assert.rejects(verify(project), (error) => error.code === 1 && /install the Kariv invoice checkout migration/.test(error.stderr));
  assert.equal(feedRequests, 0);
  rpcInstalled = true;
  await assert.rejects(verify(project), (error) => error.code === 1 && /remove 1 of 1 live offers/.test(error.stderr));
  published = feed("");
  await verify(project);
  published = "<html>wrong source</html>";
  await assert.rejects(verify(project), (error) => error.code === 1 && /German RSS channel/.test(error.stderr));
  stock = false;
  published = feed("");
  await verify(project);
  assert.equal(feedRequests, 4);
});

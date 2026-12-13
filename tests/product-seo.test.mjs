import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { productTags, productSeoSchema, previewProductUrl, seoStore, productPageMetadata } from "../lib/product-seo.ts";

process.env.LOCAL_DEMO_MODE = "true";
const load = createJiti(import.meta.url, { fsCache: false, jsx: { runtime: "automatic" }, alias: {
  "@": fileURLToPath(new URL("../", import.meta.url)),
  "server-only": fileURLToPath(new URL("../node_modules/next/dist/compiled/server-only/empty.js", import.meta.url)),
} });
const { getProductSeo, saveProductSeo, prepareProductSeo, parseProductSeo } = load("../lib/product-seo-store.ts");
const storeId = "00000000-0000-4000-8000-000000000001";
const productId = "00000000-0000-4000-8000-000000000401";
const image = "https://store.example/front.jpg";
const settings = productSeoSchema.parse({
  product_tags: "Blue, blue, Model A", focus_keyphrase: "target phrase", locale: "en",
  social_title: "Share title", social_description: "Share copy", social_image: image,
  canonical_path: "/products/master", search_visibility: "noindex",
});

test("product tags trim, deduplicate and retain international names without creating public fields", () => {
  assert.deepEqual(productTags(" Blue,blue,  Model   A ,Žlutá,\nZ\u030Clutá"), ["Blue", "Model A", "Žlutá"]);
  assert.deepEqual(productSeoSchema.parse(productSeoSchema.parse({})).product_tags, []);
  for (const invalid of [{ product_tags: "x".repeat(81) }, { product_tags: Array.from({ length: 31 }, (_, i) => String(i)) },
    { product_tags: "<tag>" }, { search_visibility: "bad" }, { store_id: "other" }]) {
    assert.throws(() => productSeoSchema.parse(invalid));
  }
});

test("canonical path stays on this store and sharing image must belong to the product", () => {
  for (const path of ["//example.org", "https://other.test", "/\\other.test", "/%2Fother.test", "other", "/x/../foo", "/x?q=1", "/x#bad", "/%00", "/%zz"]) {
    assert.throws(() => parseProductSeo({ canonical_path: path }, []), path);
  }
  assert.throws(() => parseProductSeo(settings, []));
  assert.throws(() => parseProductSeo({ social_image: "javascript:void(0)" }, ["javascript:void(0)"]));
  assert.throws(() => parseProductSeo("bad JSON", []));
});

test("search preview respects store routing and never passes mail credentials", () => {
  const store = seoStore({ id: storeId, domain: "example.org/", product_url_path: "products", product_url_path_overrides: { de: "produkt" },
    google_content_language: "en", source_locale_has_prefix: false, smtp_pass: "hidden" });
  assert.equal("smtp_pass" in store, false);
  assert.equal(previewProductUrl(store, "one", "en"), "https://example.org/products/one");
  assert.equal(previewProductUrl(store, "zwei", "de"), "https://example.org/de/produkt/zwei");
  assert.equal(previewProductUrl({ ...store, domain: null }, "one", "en"), "/products/one");
  assert.equal(previewProductUrl({ ...store, id: "7efd71bc-0287-4f40-8a2f-1de330c49522" }, "one", "de"), "https://24kariv.com/product/one");
});

test("public metadata excludes internal tags and avoids copying English overrides into localized listings", () => {
  const page = { url: "https://store.example/products/one", locale: "en", title: "Main title", description: "Main copy",
    images: [{ url: "/main.jpg", alt: "Main view" }, { url: image, alt: "Front" }] };
  const result = productPageMetadata(page, settings);
  assert.deepEqual(result.robots, { index: false, follow: true });
  assert.equal(result.alternates.canonical, "https://store.example/products/master");
  assert.equal(result.openGraph.title, "Share title");
  assert.equal(result.twitter.images[0].alt, "Front");
  assert.doesNotMatch(JSON.stringify(result), /Blue|target phrase|keywords/);
  const de = productPageMetadata({ ...page, locale: "de", title: "Titel", images: page.images.slice(0, 1) }, settings);
  assert.equal(de.alternates.canonical, page.url);
  assert.equal(de.openGraph.title, "Titel");
  assert.equal(de.openGraph.images[0].url, "https://store.example/main.jpg");
  assert.equal(productPageMetadata(page, productSeoSchema.parse({})).robots, undefined);
});

test("save, reopen, edit and clear with no cross-store or cross-variant bleed", async () => {
  const form = new FormData();
  form.set("seo_settings", JSON.stringify(settings));
  const seo = await prepareProductSeo(storeId, form, [image]);
  await saveProductSeo(storeId, productId, seo);
  assert.deepEqual((await getProductSeo(storeId, productId)).settings, settings);
  assert.equal((await getProductSeo("other", productId)).settings, null);
  assert.equal((await getProductSeo(storeId, "variant")).settings, null);
  await saveProductSeo(storeId, productId, { ...seo, product_tags: ["New"] });
  assert.deepEqual((await getProductSeo(storeId, productId)).settings.product_tags, ["New"]);
  await saveProductSeo(storeId, productId, productSeoSchema.parse({}));
  assert.equal((await getProductSeo(storeId, productId)).settings, null);
});

test("SEO controls use saved content, omit unmodified inputs and handle missing setup", () => {
  const { ProductSeoFields, SeoChecks } = load("../app/dashboard/products/product-seo-fields.tsx");
  const props = { state: { settings, error: null }, locale: "en", focusPhrase: settings.focus_keyphrase,
    suggestions: ["Blue", "Brand A"], media: [{ id: "photo", url: image, title: "Main photo", alt: "" }] };
  const render = extra => renderToStaticMarkup(createElement(ProductSeoFields, { ...props, ...extra }));
  const html = render({});
  assert.match(html, /Remove tag Blue/);
  assert.match(html, /Brand A/);
  assert.match(html, /Share title/);
  assert.doesNotMatch(html, /name="seo_settings"/);
  assert.match(render({ focusPhrase: "new phrase" }), /name="seo_settings"/);
  const removed = render({ media: [] });
  assert.match(removed, /name="seo_settings"/);
  assert.ok(!removed.includes(image));
  const offline = render({ state: { error: "Missing setup", settings: null } });
  assert.match(offline, /Missing setup/);
  assert.doesNotMatch(offline, /<input/);
  const checks = renderToStaticMarkup(createElement(SeoChecks, { ...props, slug: "model", title: "Target phrase", description: "Description", copy: "Sample" }));
  assert.match(checks, /Missing alt text: 1/);
  assert.match(checks, /Complete: <\/span>Phrase in search title/);
  assert.match(checks, /Review: <\/span>Phrase in product copy/);
});

test("CSV backups round-trip private SEO data separately from attributes", () => {
  const { buildProductBackupRows, parseCsvTable, productRowsToCsv, parseProductImportRow } = load("../lib/product-transfer.ts");
  const lookups = { categories: [], brands: [], families: [], collections: [], seo: new Map([[productId, settings]]) };
  const product = { id: productId, name: "Model", slug: "model", images: [image], attributes: { Size: "XL" } };
  const rows = buildProductBackupRows([product, { ...product, id: "other" }], lookups);
  const [one, two] = parseCsvTable(productRowsToCsv(rows));
  assert.deepEqual(JSON.parse(one.attributes), { Size: "XL" });
  assert.deepEqual(parseProductSeo(one.seo_settings, parseProductImportRow(one).images), settings);
  assert.equal(two.seo_settings, "");
  assert.equal(parseProductImportRow({ name: "Old", slug: "old" }).seo_settings, undefined);
});

test("typing, selecting suggestions, pressing Enter and clearing tags update the submitted form", async () => {
  const { createRequire } = await import("node:module");
  const { JSDOM } = createRequire(import.meta.resolve("isomorphic-dompurify"))("jsdom");
  const dom = new JSDOM("<form></form>");
  const { window } = dom;
  const form = window.document.querySelector("form");
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ProductSeoFields } = load("../app/dashboard/products/product-seo-fields.tsx");
  const root = createRoot(form);
  try {
    const initial = productSeoSchema.parse({ product_tags: ["Blue"], social_image: image });
    const render = media => act(() => root.render(createElement(ProductSeoFields, {
      state: { settings: initial, error: null }, locale: "en", focusPhrase: "", suggestions: ["Denim"], media,
    })));
    await render([{ id: "photo", url: image, title: "Main photo", alt: "" }]);
    const submitted = () => JSON.parse(new window.FormData(form).get("seo_settings"));
    const input = form.querySelector("#product_tags");
    const type = value => act(() => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(input, value);
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await type("BLUE, Workwear, Cotton");
    assert.deepEqual(submitted().product_tags, ["Blue", "Workwear", "Cotton"]);
    await act(() => Array.from(form.querySelectorAll("button")).find(button => button.textContent === "Denim").click());
    assert.deepEqual(submitted().product_tags, ["Blue", "Workwear", "Cotton", "Denim"]);
    await type("Indigo");
    await act(() => { input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    assert.equal(input.value, "");
    assert.equal(submitted().product_tags.at(-1), "Indigo");
    await render([]);
    assert.equal(submitted().social_image, "");
    for (const button of form.querySelectorAll("button[aria-label^='Remove tag ']")) {
      await act(() => button.click());
    }
    assert.deepEqual(submitted().product_tags, []);
  } finally {
    await act(() => root.unmount());
    dom.window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});

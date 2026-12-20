import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
const file = new URL("../app/dashboard/products/bulk-product-controls.tsx", import.meta.url);
const source = ts.transpileModule(readFileSync(file, "utf8"), {
  fileName: file.pathname,
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const module = { exports: {} };
compileFunction(source, ["module", "exports", "require"])(module, module.exports, (name) => {
  if (name === "react" || name === "react/jsx-runtime") return require(name);
  return {};
});
const { SelectionCheckbox, BulkProductControls } = module.exports;

function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node?.props) return [];
  return [node, ...elements(node.props.children)];
}

test("a partially selected group toggles only its own products", () => {
  const changes = [];
  const selection = { selectedIds: new Set(["a", "another-page"]), isPending: false,
    select: (...args) => changes.push(args) };
  const box = SelectionCheckbox({ ids: ["a", "b"], selection, label: "Select variations" }).props;
  assert.equal(box.checked, false);
  const input = {};
  box.ref(input);
  assert.equal(input.indeterminate, true);
  box.onChange({ target: { checked: true } });
  assert.deepEqual(changes, [[["a", "b"], true]]);
  assert.equal(SelectionCheckbox({ ids: [], selection, label: "Empty" }).props.disabled, true);
});

test("selecting a whole page offers an explicit catalog-wide selection and a separate clear action", () => {
  const changes = [];
  const selectedIds = new Set(["a", "b"]);
  const selection = { selectedIds, isPending: false, select: (...args) => changes.push(args) };
  const pageIds = ["a", "b"];
  const allIds = [...pageIds, "c"];
  const controls = () => elements(BulkProductControls({ selection, pageIds, allIds, paginated: true }));
  const rows = controls();
  const header = rows.find((node) => node.type === SelectionCheckbox);
  assert.deepEqual(header.props.ids, pageIds);
  const buttons = rows.filter((node) => node.props.onClick);
  assert.equal(buttons.length, 2);
  buttons[0].props.onClick();
  buttons[1].props.onClick();
  assert.deepEqual(changes, [[allIds, true], [pageIds, false]]);
  selectedIds.delete("b");
  assert.equal(controls().filter((node) => node.props.onClick).length, 1);
});

test("Manage selected syncs only the selected IDs, including selections across pages", () => {
  const calls = [];
  const selection = {
    selectedIds: new Set(["variant", "another-page"]), isPending: false,
    sync: { running: false, disabled: false, start: ids => calls.push(ids) },
  };
  const option = () => elements(BulkProductControls({
    selection, pageIds: ["variant", "other"], allIds: ["variant", "other", "another-page"],
  })).find(node => node.props.onSelect && Array.isArray(node.props.children) &&
      node.props.children.some(child => typeof child === "string" && child.includes("Sync to Google Merchant")));
  assert.equal(option().props.disabled, false);
  option().props.onSelect();
  assert.deepEqual(calls, [["variant", "another-page"]]);
  selection.isPending = true;
  assert.equal(option().props.disabled, true);
  selection.isPending = false;
  selection.sync.disabled = true;
  assert.equal(option().props.disabled, true);
  selection.sync = null;
  assert.equal(option(), undefined);
});

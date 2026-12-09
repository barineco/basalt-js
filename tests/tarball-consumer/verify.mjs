import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { compile } from "@barineco/basalt-compiler";
import { createRoot, createSignal, createEffect } from "@barineco/basalt-reactive";

const here = dirname(fileURLToPath(import.meta.url));

const nodeModules = realpathSync(join(here, "node_modules"));
for (const name of ["necoherence", "necoherence-http-adapter", "neco-quotient-encoding", "@barineco/basalt-reactive", "@barineco/basalt-dom", "@barineco/basalt-compiler"]) {
  const entry = join(here, "node_modules", ...name.split("/"));
  assert.ok(!lstatSync(entry).isSymbolicLink(), `${name} must not be a symlink`);
  const real = realpathSync(entry);
  assert.ok(real.startsWith(nodeModules + sep), `${name} must resolve inside the consumer: ${real}`);
  assert.ok(!real.includes(`${sep}packages${sep}`), `${name} must not resolve to workspace sources: ${real}`);
}

const source = `import { createRoot, createSignal } from "@barineco/basalt-reactive";
import { mountDomProjection } from "@barineco/basalt-dom";
const Counter = () => {
  const [count, setCount] = createSignal(0);
  return (<div id="app"><span id="count">{count()}</span><button id="inc" onClick={() => setCount(count() + 1)}>+1</button></div>);
};
createRoot(() => { mountDomProjection({ document }); document.body.appendChild(<Counter />); });
`;
const compiled = compile(source, { filename: "consumer-fixture.tsx" }).code;
assert.ok(compiled.includes("@barineco/basalt-dom"), "compiled output must reference @barineco/basalt-dom");
assert.ok(compiled.includes("template"), "compiled output must use DOM templates");

{
  const [value, setValue] = createSignal(1);
  let observed = 0;
  createRoot(() => createEffect(() => { observed = value(); }));
  setValue(41);
  assert.equal(observed, 41, "signal updates propagate through the dependency graph");
}

const work = join(here, ".work");
mkdirSync(work, { recursive: true });
const modulePath = join(work, "consumer-fixture.mjs");
writeFileSync(modulePath, compiled);
const dom = new JSDOM("<!doctype html><html><body></body></html>");
for (const key of ["document", "Event", "CustomEvent", "Node", "Element", "HTMLElement", "SVGElement", "NodeFilter", "DocumentFragment", "MutationObserver"]) {
  if (dom.window[key] !== undefined) globalThis[key] = dom.window[key];
}
await import(pathToFileURL(modulePath).href);
const count = dom.window.document.getElementById("count");
assert.ok(count, "compiled view must project #count");
assert.equal(count.textContent, "0");
const inc = dom.window.document.getElementById("inc");
inc.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
assert.equal(count.textContent, "1", "delegated click updates the signal and re-projects the DOM");
inc.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
assert.equal(count.textContent, "2");

const tsc = spawnSync(join(here, "node_modules", ".bin", "tsc"), ["-p", join(here, "tsconfig.json")], { cwd: here, encoding: "utf8" });
assert.equal(tsc.status, 0, `consumer typecheck failed:\n${tsc.stdout}${tsc.stderr}`);

for (const specifier of [
  "@barineco/basalt-reactive/dist/index.js",
  "@barineco/basalt-dom/dist/index.js",
  "@barineco/basalt-compiler/dist/index.js",
  "necoherence/dist/index.js",
  "necoherence-http-adapter/dist/index.js",
  "neco-quotient-encoding/dist/index.js",
]) {
  const rejected = await import(specifier).then(() => null, error => error);
  assert.ok(rejected, `${specifier} must not resolve`);
  assert.equal(rejected.code, "ERR_PACKAGE_PATH_NOT_EXPORTED", `${specifier} rejected for the wrong reason: ${rejected.code}`);
}

console.log("tarball consumer: 6 checks passed (provenance, compiler, runtime, DOM adapter, typecheck, exports closure)");

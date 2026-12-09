import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { compile } from "@barineco/basalt-compiler";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const jsx = {
  name: "basalt-jsx",
  setup(buildApi: { onLoad: (filter: { filter: RegExp }, cb: (args: { path: string }) => Promise<{ contents: string; loader: "js" }>) => void }) {
    buildApi.onLoad({ filter: /\.tsx$/ }, async args => {
      const source = await readFile(args.path, "utf8");
      return { contents: compile(source, { filename: args.path }).code, loader: "js" };
    });
  },
};

const bundled = await build({
  absWorkingDir: root,
  entryPoints: ["tests/consumer/main.tsx"],
  bundle: true,
  write: false,
  format: "iife",
  target: "es2022",
  plugins: [jsx],
});
assert.equal(bundled.errors.length, 0, `consumer bundle must build: ${JSON.stringify(bundled.errors)}`);
const code = bundled.outputFiles[0].text;

const html = await readFile(resolve(root, "tests/consumer/index.html"), "utf8");
const dom = new JSDOM(html, { runScripts: "outside-only" });
if (typeof dom.window.TextEncoder === "undefined") (dom.window as unknown as { TextEncoder: typeof TextEncoder }).TextEncoder = TextEncoder;
dom.window.eval(code);

const count = dom.window.document.getElementById("count");
assert.ok(count, "consumer view must project #count");
assert.equal(count.textContent, "0");
const inc = dom.window.document.getElementById("inc")!;
inc.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
assert.equal(count.textContent, "1", "click updates the signal and re-projects the DOM");
inc.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
assert.equal(count.textContent, "2");

console.log("synthesis consumer: 1 case passed (minimal consumer via package exports surface)");

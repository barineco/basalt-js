import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compile } from "@barineco/basalt-compiler";
import type { DomProjection } from "@barineco/basalt-dom";
import {
  drainEvaluationDiagnostics,
  drainLifecycleDiagnostics,
} from "@barineco/basalt-reactive";
import { build, type Plugin } from "esbuild";
import { JSDOM } from "jsdom";
import {
  buildLocaleUrl,
  parseLocaleQuery,
  type Locale,
} from "../examples/i18n.ts";
import {
  createDemoSiteServer,
  ensureDemoSiteBuilt,
  normalizeBasePath,
  parsePort,
} from "../scripts/serve-demo-site.mjs";

interface MountDemoSiteOptions {
  readonly initialLocale?: Locale;
  readonly locationHref?: string;
  readonly replaceUrl?: (nextUrl: string) => void;
}

interface DemoSiteSession {
  readonly dispose: () => void;
  readonly projection: DomProjection;
}

interface PageHideEventLike {
  readonly persisted: boolean;
}

interface PageHideTarget {
  addEventListener(type: "pagehide", listener: (event: PageHideEventLike) => void): void;
  removeEventListener(type: "pagehide", listener: (event: PageHideEventLike) => void): void;
}

interface CompiledDemoSiteModule {
  readonly mountDemoSite: (root: HTMLElement, options?: MountDemoSiteOptions) => () => void;
  readonly mountDemoSiteSession: (root: HTMLElement, options?: MountDemoSiteOptions) => DemoSiteSession;
  readonly attachPageHideDisposal: (target: PageHideTarget, dispose: () => void) => void;
}

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST_DIR = resolve(REPO_ROOT, "dist");
const EXPECTED_INITIAL_HANDLERS = 32;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isCompiledDemoSiteModule = (value: unknown): value is CompiledDemoSiteModule =>
  isRecord(value)
  && typeof value.mountDemoSite === "function"
  && typeof value.mountDemoSiteSession === "function"
  && typeof value.attachPageHideDisposal === "function";

const collectFiles = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const fullPath = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectFiles(fullPath)));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
};

const verifyBuildArtifactsAndHygiene = async (): Promise<void> => {
  for (const filename of ["index.html", "ja/index.html", "styles.css", "main.js"]) {
    const info = await stat(resolve(DIST_DIR, filename));
    assert.ok(info.isFile() && info.size > 0, `dist/${filename} must exist and be non-empty`);
  }
  const nojekyll = await stat(resolve(DIST_DIR, ".nojekyll"));
  assert.ok(nojekyll.isFile() && nojekyll.size === 0, "dist/.nojekyll must exist and be 0 bytes");

  const distFiles = (await collectFiles(DIST_DIR))
    .map(filePath => filePath.slice(DIST_DIR.length + 1).replaceAll("\\", "/"))
    .sort();
  assert.deepEqual(distFiles, [".nojekyll", "index.html", "ja/index.html", "main.js", "styles.css"]);

  for (const staticFile of ["index.html", "ja/index.html", "styles.css"]) {
    const builtBytes = await readFile(resolve(DIST_DIR, staticFile));
    const sourceBytes = await readFile(resolve(REPO_ROOT, "site", staticFile));
    assert.equal(builtBytes.equals(sourceBytes), true, `dist/${staticFile} must match site/${staticFile}`);
  }

  const html = await readFile(resolve(DIST_DIR, "index.html"), "utf8");
  assert.ok(html.includes('<link rel="icon" href="data:,">'), "dist/index.html must define inline data:, favicon");
  assert.ok(html.includes('href="./styles.css"'), "dist/index.html must reference ./styles.css relatively");
  assert.ok(html.includes('src="./main.js"'), "dist/index.html must reference ./main.js relatively");
  assert.equal(/(?:href|src)\s*=\s*["']\//.test(html), false, "dist/index.html must not contain root-absolute asset paths");
  assert.equal(/<script[^>]+src\s*=\s*["']https?:\/\//i.test(html), false, "dist/index.html must not load external scripts");
  assert.equal(/<link[^>]+href\s*=\s*["']https?:\/\//i.test(html), false, "dist/index.html must not load external stylesheets");

  const jaHtml = await readFile(resolve(DIST_DIR, "ja/index.html"), "utf8");
  assert.ok(jaHtml.includes('<html lang="ja" data-locale="ja">'), "dist/ja/index.html must declare lang=\"ja\" and data-locale=\"ja\"");
  assert.ok(jaHtml.includes('<meta name="color-scheme" content="light dark">'), "dist/ja/index.html must declare light dark color-scheme");
  assert.ok(jaHtml.includes("<title>BasaltJS サンプル</title>"), "dist/ja/index.html must declare Japanese title");
  assert.ok(jaHtml.includes('<link rel="icon" href="data:,">'), "dist/ja/index.html must define inline data:, favicon");
  assert.ok(jaHtml.includes('href="../styles.css"'), "dist/ja/index.html must reference ../styles.css relatively");
  assert.ok(jaHtml.includes('src="../main.js"'), "dist/ja/index.html must reference ../main.js relatively");
  assert.equal(/(?:href|src)\s*=\s*["']\//.test(jaHtml), false, "dist/ja/index.html must not contain root-absolute asset paths");
  assert.equal(/<script[^>]+src\s*=\s*["']https?:\/\//i.test(jaHtml), false, "dist/ja/index.html must not load external scripts");
  assert.equal(/<link[^>]+href\s*=\s*["']https?:\/\//i.test(jaHtml), false, "dist/ja/index.html must not load external stylesheets");

  const bundle = await readFile(resolve(DIST_DIR, "main.js"), "utf8");
  assert.equal(/(?:from\s+["']node:|import\s*\(\s*["']node:|require\s*\(\s*["']node:)/.test(bundle), false, "dist/main.js must contain zero node:* imports");
  assert.equal(/\$\$click\s*=/.test(bundle), false, "dist/main.js must route all onClick handlers through managed addEventListener without direct $$click assignments");

  const sourceFiles = [
    ...(await collectFiles(resolve(REPO_ROOT, "site"))),
    ...(await collectFiles(resolve(REPO_ROOT, "examples"))),
  ];
  for (const filePath of sourceFiles) {
    const content = await readFile(filePath, "utf8");
    assert.equal(content.includes("innerHTML"), false, `${filePath} must not contain innerHTML`);
    assert.equal(content.includes("outerHTML"), false, `${filePath} must not contain outerHTML`);
    assert.equal(content.includes("box-shadow"), false, `${filePath} must not contain box-shadow`);
    assert.equal(content.includes("localStorage"), false, `${filePath} must not contain localStorage`);
    assert.equal(content.includes("sessionStorage"), false, `${filePath} must not contain sessionStorage`);
    assert.equal(content.includes("\u2014"), false, `${filePath} must not contain em-dash`);
    assert.equal(content.includes("\u2013"), false, `${filePath} must not contain en-dash`);
  }
};

const EXTERNAL_PACKAGES = new Set([
  "@barineco/basalt-reactive",
  "@barineco/basalt-dom",
  "necoherence",
  "necoherence-http-adapter",
]);

const buildSharedModuleForTest = async (outFile: string): Promise<void> => {
  const jsxPlugin: Plugin = {
    name: "basalt-test-jsx",
    setup(buildApi) {
      buildApi.onLoad({ filter: /\.tsx$/ }, async args => {
        const source = await readFile(args.path, "utf8");
        return { contents: compile(source, { filename: args.path }).code, loader: "js" };
      });
    },
  };
  const externalResolver: Plugin = {
    name: "basalt-test-external",
    setup(buildApi) {
      buildApi.onResolve({ filter: /^[^./]/ }, args => {
        if (!EXTERNAL_PACKAGES.has(args.path)) return undefined;
        return { path: import.meta.resolve(args.path), external: true };
      });
    },
  };
  const result = await build({
    absWorkingDir: REPO_ROOT,
    entryPoints: [resolve(REPO_ROOT, "site/main.tsx")],
    outfile: outFile,
    bundle: true,
    format: "esm",
    target: "es2022",
    plugins: [externalResolver, jsxPlugin],
  });
  assert.equal(result.errors.length, 0, `test bundle errors: ${JSON.stringify(result.errors)}`);
};

const rawHttpRequest = (
  port: number,
  method: "GET" | "HEAD" | "POST",
  path: string,
): Promise<{ readonly statusCode: number; readonly headers: Record<string, string | string[] | undefined>; readonly body: string }> =>
  new Promise((resolveResponse, rejectResponse) => {
    const req = httpRequest({ host: "127.0.0.1", port, method, path }, res => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      res.on("end", () => {
        resolveResponse({
          statusCode: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    req.on("error", rejectResponse);
    req.end();
  });

const setGlobalProperty = (key: string, value: unknown): PropertyDescriptor | undefined => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, {
    value,
    configurable: true,
    writable: true,
    enumerable: true,
  });
  return previous;
};

const restoreGlobalProperty = (key: string, previous: PropertyDescriptor | undefined): void => {
  if (previous) {
    Object.defineProperty(globalThis, key, previous);
  } else {
    Reflect.deleteProperty(globalThis, key);
  }
};

const createPageHideEvent = (win: JSDOM["window"], persisted: boolean): Event => {
  const event = new win.Event("pagehide");
  Object.defineProperty(event, "persisted", { value: persisted, enumerable: true });
  return event;
};

const verifyInteractiveSiteInJsdom = async (): Promise<void> => {
  const workDir = mkdtempSync(join(tmpdir(), "basalt-demo-site-test-"));
  const compiledPath = join(workDir, "site-main.mjs");
  const dom = new JSDOM("<!doctype html><html lang=\"en\"><body><div id=\"mount-point\"></div></body></html>", {
    url: "https://barineco.github.io/basalt-js/",
  });

  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
  const globalEntries: readonly (readonly [string, unknown])[] = [
    ["window", dom.window],
    ["document", dom.window.document],
    ["Node", dom.window.Node],
    ["Element", dom.window.Element],
    ["HTMLElement", dom.window.HTMLElement],
    ["HTMLButtonElement", dom.window.HTMLButtonElement],
    ["Event", dom.window.Event],
    ["CustomEvent", dom.window.CustomEvent],
    ["MouseEvent", dom.window.MouseEvent],
  ];
  for (const [key, value] of globalEntries) {
    savedGlobals.set(key, setGlobalProperty(key, value));
  }

  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const sleep = (ms: number): Promise<void> => new Promise(resolveWait => {
    realSetTimeout(resolveWait, ms);
  });
  const waitUntil = async (predicate: () => boolean, timeoutMs: number, label: string): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await sleep(15);
    }
    assert.fail(`Timed out waiting for: ${label}`);
  };
  const trackedTimers = new Set<ReturnType<typeof setTimeout>>();

  const trackedSetTimeout = (
    callback: (...args: readonly unknown[]) => void,
    delay?: number,
    ...args: readonly unknown[]
  ): ReturnType<typeof setTimeout> => {
    const handle = realSetTimeout(() => {
      trackedTimers.delete(handle);
      callback(...args);
    }, delay);
    trackedTimers.add(handle);
    return handle;
  };

  const trackedClearTimeout = (handle?: ReturnType<typeof setTimeout>): void => {
    if (handle !== undefined) {
      trackedTimers.delete(handle);
      realClearTimeout(handle);
    }
  };

  try {
    await buildSharedModuleForTest(compiledPath);
    const loaded: unknown = await import(pathToFileURL(compiledPath).href);
    assert.ok(isCompiledDemoSiteModule(loaded), "compiled site module must export mountDemoSite, mountDemoSiteSession, and attachPageHideDisposal");

    assert.deepEqual(drainEvaluationDiagnostics(), []);
    assert.deepEqual(drainLifecycleDiagnostics(), []);

    const root = dom.window.document.getElementById("mount-point");
    assert.ok(root instanceof dom.window.HTMLElement, "missing test mount root");

    savedGlobals.set("setTimeout", setGlobalProperty("setTimeout", trackedSetTimeout));
    savedGlobals.set("clearTimeout", setGlobalProperty("clearTimeout", trackedClearTimeout));

    const sectionOf = (id: string): Element => {
      const section = root.querySelector(`section[data-example="${id}"]`);
      assert.ok(section !== null, `missing section for ${id}`);
      return section;
    };

    const fieldOf = (section: Element, field: string): string => {
      const node = section.querySelector(`[data-field="${field}"]`);
      assert.ok(node !== null, `missing field ${field}`);
      return (node.textContent ?? "").trim();
    };

    const buttonOf = (section: Element, action: string): HTMLButtonElement => {
      const button = section.querySelector(`button[data-action="${action}"]`);
      assert.ok(button instanceof dom.window.HTMLButtonElement, `missing button ${action}`);
      return button;
    };

    const click = (section: Element, action: string): void => {
      const button = buttonOf(section, action);
      assert.equal(button.disabled, false, `button ${action} must be enabled`);
      const dispatched = button.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
      assert.equal(dispatched, true);
    };

    const replacedUrls: string[] = [];
    const session = loaded.mountDemoSiteSession(root, {
      locationHref: "https://barineco.github.io/basalt-js/?view=full#batch-projection",
      replaceUrl: nextUrl => {
        replacedUrls.push(nextUrl);
      },
    });

    assert.equal(dom.window.document.documentElement.lang, "en");
    assert.equal(dom.window.document.title, "BasaltJS: Reactive primitives");
    assert.equal(replacedUrls.length, 0, "initial mount must not rewrite URL");
    assert.equal(root.querySelectorAll("section[data-example]").length, 8);
    assert.equal(root.querySelectorAll("[data-metric]").length, 0, "sidebar must omit static metric rows");
    assert.ok(session.projection.nodes.size > 0, "projection.nodes.size must be positive");
    assert.equal(session.projection.handlers.size, EXPECTED_INITIAL_HANDLERS);
    assert.deepEqual(drainEvaluationDiagnostics(), []);
    assert.deepEqual(drainLifecycleDiagnostics(), []);

    const toggleNavButton = root.querySelector('button[data-action="toggle-nav"]');
    assert.ok(toggleNavButton instanceof dom.window.HTMLButtonElement, "missing toggle-nav button");
    const railNav = root.querySelector("nav.rail-nav");
    const railFooter = root.querySelector(".rail-footer");
    const firstRailLink = root.querySelector("a.rail-link");
    assert.ok(railNav !== null && railFooter !== null && firstRailLink !== null, "missing rail navigation nodes");
    assert.equal(toggleNavButton.getAttribute("aria-expanded"), "false");
    assert.equal(toggleNavButton.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })), true);
    assert.equal(toggleNavButton.getAttribute("aria-expanded"), "true");
    assert.equal(railNav.classList.contains("is-open"), true);
    assert.equal(railFooter.classList.contains("is-open"), true);
    assert.equal(firstRailLink.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })), true);
    assert.equal(toggleNavButton.getAttribute("aria-expanded"), "false");
    assert.equal(railNav.classList.contains("is-open"), false);
    assert.equal(railFooter.classList.contains("is-open"), false);

    const signalMemo = sectionOf("signal-memo");
    assert.equal(fieldOf(signalMemo, "count"), "1");
    assert.equal(fieldOf(signalMemo, "doubled"), "2");
    assert.equal(fieldOf(signalMemo, "parity"), "odd");
    assert.equal(fieldOf(signalMemo, "doubled-effects"), "1");
    assert.equal(fieldOf(signalMemo, "parity-effects"), "1");
    click(signalMemo, "add-one");
    assert.equal(fieldOf(signalMemo, "count"), "2");
    assert.equal(fieldOf(signalMemo, "doubled"), "4");
    assert.equal(fieldOf(signalMemo, "parity"), "even");
    assert.equal(fieldOf(signalMemo, "doubled-effects"), "2");
    assert.equal(fieldOf(signalMemo, "parity-effects"), "2");
    click(signalMemo, "add-two");
    assert.equal(fieldOf(signalMemo, "count"), "4");
    assert.equal(fieldOf(signalMemo, "doubled"), "8");
    assert.equal(fieldOf(signalMemo, "parity"), "even");
    assert.equal(fieldOf(signalMemo, "doubled-effects"), "3");
    assert.equal(fieldOf(signalMemo, "parity-effects"), "2");
    click(signalMemo, "sub-one");
    assert.equal(fieldOf(signalMemo, "count"), "3");
    assert.equal(fieldOf(signalMemo, "doubled"), "6");
    assert.equal(fieldOf(signalMemo, "parity"), "odd");
    assert.equal(fieldOf(signalMemo, "doubled-effects"), "4");
    assert.equal(fieldOf(signalMemo, "parity-effects"), "3");
    click(signalMemo, "reset");
    assert.equal(fieldOf(signalMemo, "count"), "1");
    assert.equal(fieldOf(signalMemo, "doubled"), "2");
    assert.equal(fieldOf(signalMemo, "parity"), "odd");
    assert.equal(fieldOf(signalMemo, "doubled-effects"), "1");
    assert.equal(fieldOf(signalMemo, "parity-effects"), "1");
    click(signalMemo, "add-two");
    assert.equal(fieldOf(signalMemo, "count"), "3");
    assert.equal(fieldOf(signalMemo, "doubled"), "6");
    assert.equal(fieldOf(signalMemo, "parity"), "odd");
    assert.equal(fieldOf(signalMemo, "doubled-effects"), "2");
    assert.equal(fieldOf(signalMemo, "parity-effects"), "1");
    click(signalMemo, "reset");
    assert.equal(fieldOf(signalMemo, "count"), "1");

    const untrackRead = sectionOf("untrack-read");
    assert.equal(fieldOf(untrackRead, "tracked"), "1");
    assert.equal(fieldOf(untrackRead, "step"), "10");
    assert.equal(fieldOf(untrackRead, "captured-step"), "10");
    assert.equal(fieldOf(untrackRead, "effect-runs"), "1");
    click(untrackRead, "change-step");
    assert.equal(fieldOf(untrackRead, "step"), "15");
    assert.equal(fieldOf(untrackRead, "captured-step"), "10");
    assert.equal(fieldOf(untrackRead, "effect-runs"), "1");
    click(untrackRead, "bump-tracked");
    assert.equal(fieldOf(untrackRead, "tracked"), "2");
    assert.equal(fieldOf(untrackRead, "captured-step"), "15");
    assert.equal(fieldOf(untrackRead, "sampled-sum"), "17");
    assert.equal(fieldOf(untrackRead, "effect-runs"), "2");
    click(untrackRead, "reset");
    assert.equal(fieldOf(untrackRead, "tracked"), "1");
    assert.equal(fieldOf(untrackRead, "step"), "10");
    assert.equal(fieldOf(untrackRead, "captured-step"), "10");
    assert.equal(fieldOf(untrackRead, "effect-runs"), "1");

    const batchProjection = sectionOf("batch-projection");
    assert.equal(fieldOf(batchProjection, "pair"), "0 / 0");
    assert.equal(fieldOf(batchProjection, "signal-writes"), "0");
    assert.equal(fieldOf(batchProjection, "projections"), "1");
    click(batchProjection, "apply-batch");
    assert.equal(fieldOf(batchProjection, "pair"), "3 / 2");
    assert.equal(fieldOf(batchProjection, "signal-writes"), "3");
    assert.equal(fieldOf(batchProjection, "projections"), "2");
    click(batchProjection, "apply-batch");
    assert.equal(fieldOf(batchProjection, "pair"), "6 / 5");
    assert.equal(fieldOf(batchProjection, "signal-writes"), "6");
    assert.equal(fieldOf(batchProjection, "projections"), "3");
    click(batchProjection, "apply-unbatched");
    assert.equal(fieldOf(batchProjection, "pair"), "9 / 8");
    assert.equal(fieldOf(batchProjection, "signal-writes"), "9");
    assert.equal(fieldOf(batchProjection, "projections"), "6");
    assert.equal(fieldOf(batchProjection, "history").split(" -> ").length, 5);
    click(batchProjection, "reset");
    assert.equal(fieldOf(batchProjection, "pair"), "0 / 0");
    assert.equal(fieldOf(batchProjection, "signal-writes"), "0");
    assert.equal(fieldOf(batchProjection, "projections"), "1");
    assert.equal(fieldOf(batchProjection, "history"), "0/0");

    const ownerCleanup = sectionOf("owner-cleanup");
    assert.equal(fieldOf(ownerCleanup, "status"), "active");
    assert.equal(fieldOf(ownerCleanup, "effect-runs"), "1");
    assert.equal(fieldOf(ownerCleanup, "event-runs"), "0");
    assert.equal(fieldOf(ownerCleanup, "cleanups"), "0");
    assert.equal(buttonOf(ownerCleanup, "dispose").disabled, false);
    assert.equal(buttonOf(ownerCleanup, "remount").disabled, true);
    click(ownerCleanup, "trigger");
    assert.equal(fieldOf(ownerCleanup, "effect-runs"), "2");
    assert.equal(fieldOf(ownerCleanup, "event-runs"), "1");
    click(ownerCleanup, "dispose");
    assert.equal(fieldOf(ownerCleanup, "status"), "disposed");
    assert.equal(fieldOf(ownerCleanup, "cleanups"), "1");
    assert.equal(buttonOf(ownerCleanup, "dispose").disabled, true);
    assert.equal(buttonOf(ownerCleanup, "remount").disabled, false);
    assert.equal(session.projection.handlers.size, EXPECTED_INITIAL_HANDLERS - 1);
    const secondDisposeDispatch = buttonOf(ownerCleanup, "dispose").dispatchEvent(
      new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    assert.equal(secondDisposeDispatch, true);
    assert.equal(fieldOf(ownerCleanup, "cleanups"), "1");
    assert.deepEqual(drainLifecycleDiagnostics(), []);
    click(ownerCleanup, "trigger");
    assert.equal(fieldOf(ownerCleanup, "effect-runs"), "2");
    assert.equal(fieldOf(ownerCleanup, "event-runs"), "1");
    click(ownerCleanup, "remount");
    assert.equal(fieldOf(ownerCleanup, "status"), "active");
    assert.equal(fieldOf(ownerCleanup, "effect-runs"), "3");
    assert.equal(session.projection.handlers.size, EXPECTED_INITIAL_HANDLERS);
    click(ownerCleanup, "trigger");
    assert.equal(fieldOf(ownerCleanup, "effect-runs"), "4");
    assert.equal(fieldOf(ownerCleanup, "event-runs"), "2");
    click(ownerCleanup, "reset");
    assert.equal(fieldOf(ownerCleanup, "status"), "active");
    assert.equal(fieldOf(ownerCleanup, "effect-runs"), "1");
    assert.equal(fieldOf(ownerCleanup, "event-runs"), "0");
    assert.equal(fieldOf(ownerCleanup, "cleanups"), "0");
    assert.equal(session.projection.handlers.size, EXPECTED_INITIAL_HANDLERS);

    const contextRecovery = sectionOf("context-recovery");
    assert.equal(fieldOf(contextRecovery, "default"), "default");
    assert.equal(fieldOf(contextRecovery, "outer"), "slate");
    assert.equal(fieldOf(contextRecovery, "inner"), "unmounted");
    assert.equal(fieldOf(contextRecovery, "read"), "slate");
    assert.notEqual(fieldOf(contextRecovery, "read"), "default");
    click(contextRecovery, "mount-inner");
    assert.equal(fieldOf(contextRecovery, "inner"), "moss");
    assert.equal(fieldOf(contextRecovery, "read"), "moss");
    assert.equal(buttonOf(contextRecovery, "mount-inner").disabled, true);
    assert.equal(buttonOf(contextRecovery, "dispose-inner").disabled, false);
    click(contextRecovery, "dispose-inner");
    assert.equal(fieldOf(contextRecovery, "inner"), "unmounted");
    assert.equal(fieldOf(contextRecovery, "read"), "slate");
    assert.equal(fieldOf(contextRecovery, "disposals"), "1");
    click(contextRecovery, "reset");
    assert.equal(fieldOf(contextRecovery, "inner"), "unmounted");
    assert.equal(fieldOf(contextRecovery, "read"), "slate");
    assert.equal(fieldOf(contextRecovery, "disposals"), "0");

    const delegatedEvent = sectionOf("delegated-event");
    assert.equal(fieldOf(delegatedEvent, "count"), "0");
    assert.equal(fieldOf(delegatedEvent, "last-action"), "idle");
    click(delegatedEvent, "increase");
    click(delegatedEvent, "increase");
    assert.equal(fieldOf(delegatedEvent, "count"), "2");
    assert.equal(fieldOf(delegatedEvent, "last-action"), "increase");
    const progressBar = delegatedEvent.querySelector('[data-field="progress-bar"]');
    assert.ok(progressBar instanceof dom.window.HTMLElement);
    assert.equal(progressBar.style.width, "20%");
    click(delegatedEvent, "decrease");
    assert.equal(fieldOf(delegatedEvent, "count"), "1");
    assert.equal(fieldOf(delegatedEvent, "last-action"), "decrease");
    assert.equal(progressBar.style.width, "10%");
    click(delegatedEvent, "reset");
    assert.equal(fieldOf(delegatedEvent, "count"), "0");
    assert.equal(fieldOf(delegatedEvent, "last-action"), "idle");
    assert.equal(progressBar.style.width, "0%");

    const typedRejection = sectionOf("typed-event-rejection");
    assert.equal(fieldOf(typedRejection, "quota"), "2");
    assert.equal(fieldOf(typedRejection, "revision"), "0");
    assert.equal(fieldOf(typedRejection, "outcome"), "Applied");
    assert.equal(fieldOf(typedRejection, "reason"), "none");
    click(typedRejection, "decrement");
    click(typedRejection, "decrement");
    assert.equal(fieldOf(typedRejection, "quota"), "0");
    assert.equal(fieldOf(typedRejection, "revision"), "2");
    assert.equal(fieldOf(typedRejection, "outcome"), "Applied");
    click(typedRejection, "decrement");
    assert.equal(fieldOf(typedRejection, "quota"), "0");
    assert.equal(fieldOf(typedRejection, "revision"), "2");
    assert.equal(fieldOf(typedRejection, "outcome"), "Rejected");
    assert.equal(fieldOf(typedRejection, "reason"), "below-minimum");
    for (let step = 0; step < 5; step += 1) click(typedRejection, "increment");
    assert.equal(fieldOf(typedRejection, "quota"), "5");
    assert.equal(fieldOf(typedRejection, "revision"), "7");
    assert.equal(fieldOf(typedRejection, "outcome"), "Applied");
    assert.equal(fieldOf(typedRejection, "reason"), "none");
    click(typedRejection, "increment");
    assert.equal(fieldOf(typedRejection, "quota"), "5");
    assert.equal(fieldOf(typedRejection, "revision"), "7");
    assert.equal(fieldOf(typedRejection, "outcome"), "Rejected");
    assert.equal(fieldOf(typedRejection, "reason"), "above-maximum");
    click(typedRejection, "reset");
    assert.equal(fieldOf(typedRejection, "quota"), "2");
    assert.equal(fieldOf(typedRejection, "revision"), "0");
    assert.equal(fieldOf(typedRejection, "outcome"), "Applied");
    assert.equal(fieldOf(typedRejection, "reason"), "none");

    const asyncFailure = sectionOf("async-failure");
    assert.equal(fieldOf(asyncFailure, "phase"), "Idle");
    assert.equal(buttonOf(asyncFailure, "run").disabled, false);
    assert.equal(buttonOf(asyncFailure, "cancel").disabled, true);
    click(asyncFailure, "run");
    assert.equal(fieldOf(asyncFailure, "phase"), "Issued");
    assert.equal(buttonOf(asyncFailure, "run").disabled, true);
    assert.equal(buttonOf(asyncFailure, "cancel").disabled, false);
    await waitUntil(() => fieldOf(asyncFailure, "phase") === "BoundaryFailed", 2_000, "async-failure BoundaryFailed");
    assert.equal(fieldOf(asyncFailure, "release"), "dematerialize");
    assert.ok(fieldOf(asyncFailure, "detail").includes("completionAdapterFailure"));

    click(asyncFailure, "run");
    assert.equal(fieldOf(asyncFailure, "phase"), "Issued");
    await sleep(50);
    assert.ok(trackedTimers.size > 0, "simulated fetch 180ms timer must be active before cancel");
    click(asyncFailure, "cancel");
    assert.equal(fieldOf(asyncFailure, "phase"), "cancelledAtAdapter");
    assert.equal(fieldOf(asyncFailure, "release"), "retain");
    assert.equal(trackedTimers.size, 0, "aborting active fetch must clear all timers immediately");
    await sleep(240);
    assert.equal(fieldOf(asyncFailure, "phase"), "cancelledAtAdapter");
    click(asyncFailure, "reset");
    assert.equal(fieldOf(asyncFailure, "phase"), "Idle");
    assert.equal(fieldOf(asyncFailure, "detail"), "no outcome yet");
    assert.equal(fieldOf(asyncFailure, "release"), "none");

    click(signalMemo, "add-one");
    click(untrackRead, "change-step");
    click(batchProjection, "apply-batch");
    click(ownerCleanup, "dispose");
    click(contextRecovery, "mount-inner");
    click(delegatedEvent, "increase");
    click(typedRejection, "increment");
    click(asyncFailure, "run");
    await sleep(50);
    assert.ok(trackedTimers.size > 0, "timer must be active before reset-all");

    const resetAllButton = root.querySelector('button[data-action="reset-all"]');
    assert.ok(resetAllButton instanceof dom.window.HTMLButtonElement, "missing reset-all button");
    assert.equal(resetAllButton.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })), true);

    assert.equal(trackedTimers.size, 0, "reset-all must cancel active fetch timers");
    assert.equal(fieldOf(signalMemo, "count"), "1");
    assert.equal(fieldOf(untrackRead, "step"), "10");
    assert.equal(fieldOf(batchProjection, "pair"), "0 / 0");
    assert.equal(fieldOf(ownerCleanup, "status"), "active");
    assert.equal(fieldOf(contextRecovery, "read"), "slate");
    assert.equal(fieldOf(delegatedEvent, "count"), "0");
    assert.equal(fieldOf(typedRejection, "quota"), "2");
    assert.equal(fieldOf(typedRejection, "revision"), "0");
    assert.equal(fieldOf(asyncFailure, "phase"), "Idle");
    assert.deepEqual(drainEvaluationDiagnostics(), []);
    assert.deepEqual(drainLifecycleDiagnostics(), []);

    click(signalMemo, "add-one");
    click(signalMemo, "add-two");
    assert.equal(fieldOf(signalMemo, "count"), "4");
    assert.equal(fieldOf(signalMemo, "doubled"), "8");
    assert.equal(fieldOf(signalMemo, "parity"), "even");
    assert.equal(fieldOf(signalMemo, "doubled-effects"), "3");
    assert.equal(fieldOf(signalMemo, "parity-effects"), "2");

    click(untrackRead, "change-step");
    assert.equal(fieldOf(untrackRead, "tracked"), "1");
    assert.equal(fieldOf(untrackRead, "step"), "15");
    assert.equal(fieldOf(untrackRead, "captured-step"), "10");
    assert.equal(fieldOf(untrackRead, "effect-runs"), "1");

    click(batchProjection, "apply-batch");
    assert.equal(fieldOf(batchProjection, "pair"), "3 / 2");
    assert.equal(fieldOf(batchProjection, "signal-writes"), "3");
    assert.equal(fieldOf(batchProjection, "projections"), "2");

    click(ownerCleanup, "dispose");
    assert.equal(fieldOf(ownerCleanup, "cleanups"), "1");
    click(contextRecovery, "mount-inner");
    assert.equal(fieldOf(contextRecovery, "read"), "moss");
    click(typedRejection, "decrement");
    click(typedRejection, "decrement");
    click(typedRejection, "decrement");
    assert.equal(fieldOf(typedRejection, "quota"), "0");
    assert.equal(fieldOf(typedRejection, "revision"), "2");
    assert.equal(fieldOf(typedRejection, "outcome"), "Rejected");
    assert.equal(fieldOf(typedRejection, "reason"), "below-minimum");
    click(delegatedEvent, "increase");
    assert.equal(fieldOf(delegatedEvent, "count"), "1");
    assert.equal(fieldOf(delegatedEvent, "last-action"), "increase");
    const progressBeforeSwitch = delegatedEvent.querySelector<HTMLElement>('[data-field="progress-bar"]')?.style.width;
    assert.equal(progressBeforeSwitch, "10%");

    const enButton = root.querySelector('button[data-action="set-locale-en"]');
    const jaButton = root.querySelector('button[data-action="set-locale-ja"]');
    assert.ok(enButton instanceof dom.window.HTMLButtonElement, "missing EN locale button");
    assert.ok(jaButton instanceof dom.window.HTMLButtonElement, "missing JA locale button");
    assert.equal(enButton.getAttribute("aria-pressed"), "true");
    assert.equal(jaButton.getAttribute("aria-pressed"), "false");

    const nodesBeforeSwitch = session.projection.nodes.size;
    const handlersBeforeSwitch = session.projection.handlers.size;
    const signalMemoNodeBefore = sectionOf("signal-memo");

    assert.equal(jaButton.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })), true);

    assert.equal(dom.window.document.documentElement.lang, "ja");
    assert.equal(dom.window.document.title, "BasaltJS サンプル");
    assert.equal(root.querySelector("h1")?.textContent?.trim(), "状態を見渡すリアクティブ");
    assert.equal(enButton.getAttribute("aria-pressed"), "false");
    assert.equal(jaButton.getAttribute("aria-pressed"), "true");
    assert.equal(toggleNavButton.textContent?.trim(), "目次");
    assert.equal(resetAllButton.textContent?.trim(), "すべてリセット");
    assert.deepEqual(
      [...root.querySelectorAll("section[data-example] h2")].map(node => (node.textContent ?? "").trim()),
      [
        "Signal と Memo",
        "untrack での読み取り",
        "バッチ更新",
        "Owner のクリーンアップ",
        "Context の上書きと復帰",
        "イベント委譲",
        "型付きのイベント拒否",
        "非同期リクエストの失敗",
      ],
    );
    assert.deepEqual(replacedUrls, ["/basalt-js/?view=full&lang=ja#batch-projection"]);
    assert.equal(jaButton.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })), true);
    assert.deepEqual(replacedUrls, ["/basalt-js/?view=full&lang=ja#batch-projection"]);

    assert.equal(sectionOf("signal-memo"), signalMemoNodeBefore, "switching locale must update nodes in place");
    assert.equal(session.projection.nodes.size, nodesBeforeSwitch, "switching locale must preserve active node count");
    assert.equal(session.projection.handlers.size, handlersBeforeSwitch, "switching locale must preserve active handler count");
    assert.equal(fieldOf(signalMemo, "count"), "4");
    assert.equal(fieldOf(signalMemo, "doubled"), "8");
    assert.equal(fieldOf(signalMemo, "parity"), "偶数");
    assert.equal(signalMemo.querySelector('[data-field="parity"]')?.getAttribute("data-state"), "even");
    assert.equal(fieldOf(signalMemo, "doubled-effects"), "3");
    assert.equal(fieldOf(signalMemo, "parity-effects"), "2");
    assert.equal(fieldOf(untrackRead, "tracked"), "1");
    assert.equal(fieldOf(untrackRead, "step"), "15");
    assert.equal(fieldOf(untrackRead, "captured-step"), "10");
    assert.equal(fieldOf(untrackRead, "effect-runs"), "1");
    assert.equal(fieldOf(batchProjection, "pair"), "3 / 2");
    assert.equal(fieldOf(batchProjection, "signal-writes"), "3");
    assert.equal(fieldOf(batchProjection, "projections"), "2");
    assert.equal(fieldOf(ownerCleanup, "status"), "破棄済み");
    assert.equal(ownerCleanup.querySelector('[data-field="status"]')?.getAttribute("data-state"), "disposed");
    assert.equal(fieldOf(ownerCleanup, "cleanups"), "1");
    assert.equal(fieldOf(contextRecovery, "inner"), "moss");
    assert.equal(fieldOf(contextRecovery, "read"), "moss");
    assert.equal(fieldOf(typedRejection, "quota"), "0");
    assert.equal(fieldOf(typedRejection, "revision"), "2");
    assert.equal(fieldOf(typedRejection, "outcome"), "Rejected");
    assert.equal(fieldOf(typedRejection, "reason"), "below-minimum");
    assert.equal(fieldOf(delegatedEvent, "count"), "1");
    assert.equal(fieldOf(delegatedEvent, "last-action"), "増やす");
    assert.equal(
      delegatedEvent.querySelector<HTMLElement>('[data-field="progress-bar"]')?.style.width,
      "10%",
    );
    assert.equal(fieldOf(asyncFailure, "detail"), "まだ結果はありません");
    assert.equal(fieldOf(asyncFailure, "release"), "なし");
    assert.deepEqual(drainEvaluationDiagnostics(), []);
    assert.deepEqual(drainLifecycleDiagnostics(), []);

    assert.equal(enButton.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })), true);
    assert.equal(dom.window.document.documentElement.lang, "en");
    assert.equal(dom.window.document.title, "BasaltJS: Reactive primitives");
    assert.equal(root.querySelector("h1")?.textContent?.trim(), "Reactive primitives, made observable.");
    assert.equal(enButton.getAttribute("aria-pressed"), "true");
    assert.equal(jaButton.getAttribute("aria-pressed"), "false");
    assert.deepEqual(replacedUrls, [
      "/basalt-js/?view=full&lang=ja#batch-projection",
      "/basalt-js/?view=full&lang=en#batch-projection",
    ]);
    assert.equal(fieldOf(signalMemo, "count"), "4");
    assert.equal(fieldOf(signalMemo, "parity"), "even");
    assert.equal(fieldOf(signalMemo, "doubled-effects"), "3");
    assert.equal(fieldOf(signalMemo, "parity-effects"), "2");
    assert.equal(fieldOf(untrackRead, "step"), "15");
    assert.equal(fieldOf(untrackRead, "effect-runs"), "1");
    assert.equal(fieldOf(batchProjection, "pair"), "3 / 2");
    assert.equal(fieldOf(batchProjection, "projections"), "2");
    assert.equal(fieldOf(ownerCleanup, "status"), "disposed");

    assert.equal(resetAllButton.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })), true);
    assert.equal(session.projection.handlers.size, EXPECTED_INITIAL_HANDLERS);

    click(contextRecovery, "mount-inner");
    assert.equal(fieldOf(contextRecovery, "read"), "moss");
    click(asyncFailure, "run");
    assert.equal(fieldOf(asyncFailure, "phase"), "Issued");
    await sleep(50);
    assert.ok(trackedTimers.size > 0, "simulated fetch timer must be live before session.dispose");

    const interactiveElements = [...root.querySelectorAll("button, a.rail-link")];
    assert.ok(interactiveElements.length > 0, "interactive elements must exist before dispose");
    for (const element of interactiveElements) {
      assert.equal(typeof Reflect.get(element, "$$click"), "function", "every click target must carry managed $$click while mounted");
    }

    session.dispose();
    session.dispose();

    assert.equal(session.projection.nodes.size, 0, "all projected nodes must be released on dispose");
    assert.equal(session.projection.handlers.size, 0, "all projected handlers must be released on dispose");
    for (const element of interactiveElements) {
      assert.equal(Reflect.get(element, "$$click"), undefined, "every managed $$click handler must be removed on dispose");
    }
    assert.equal(trackedTimers.size, 0, "no timers may remain active after dispose");
    assert.deepEqual(drainEvaluationDiagnostics(), []);
    assert.deepEqual(drainLifecycleDiagnostics(), []);

    await sleep(240);
    assert.equal(trackedTimers.size, 0, "no delayed timers may appear after dispose");
    assert.deepEqual(drainEvaluationDiagnostics(), []);
    assert.deepEqual(drainLifecycleDiagnostics(), []);

    const disposeOnPageHide = loaded.mountDemoSite(root);
    loaded.attachPageHideDisposal(dom.window, disposeOnPageHide);
    assert.ok(root.querySelector(".site-layout") !== null);
    assert.equal(dom.window.dispatchEvent(createPageHideEvent(dom.window, true)), true);
    assert.ok(root.querySelector(".site-layout") !== null, "persisted pagehide (bfcache) must keep mounted site intact");
    assert.equal(dom.window.dispatchEvent(createPageHideEvent(dom.window, false)), true);
    assert.equal(root.querySelector(".site-layout"), null, "non-persisted pagehide must dispose mounted site");
    assert.equal(dom.window.dispatchEvent(createPageHideEvent(dom.window, false)), true);
    assert.deepEqual(drainEvaluationDiagnostics(), []);
    assert.deepEqual(drainLifecycleDiagnostics(), []);

    const queryReplacedUrls: string[] = [];
    dom.window.document.documentElement.lang = "en";
    delete dom.window.document.documentElement.dataset.locale;
    const queryJaSession = loaded.mountDemoSiteSession(root, {
      locationHref: "https://barineco.github.io/basalt-js/?lang=ja#signal-memo",
      replaceUrl: nextUrl => {
        queryReplacedUrls.push(nextUrl);
      },
    });
    assert.equal(dom.window.document.documentElement.lang, "ja");
    assert.equal(dom.window.document.title, "BasaltJS サンプル");
    assert.equal(root.querySelector("h1")?.textContent?.trim(), "状態を見渡すリアクティブ");
    assert.equal(buttonOf(sectionOf("batch-projection"), "apply-batch").textContent?.trim(), "まとめて 3 回更新");
    assert.equal(buttonOf(sectionOf("async-failure"), "run").textContent?.trim(), "失敗するリクエストを実行");
    assert.equal(queryReplacedUrls.length, 0);
    queryJaSession.dispose();

    dom.window.document.documentElement.lang = "en";
    dom.window.document.documentElement.dataset.locale = "ja";
    const dataLocaleSession = loaded.mountDemoSiteSession(root, {
      locationHref: "https://barineco.github.io/basalt-js/ja/?lang=unknown",
    });
    assert.equal(dom.window.document.documentElement.lang, "ja");
    assert.equal(dom.window.document.title, "BasaltJS サンプル");
    assert.equal(root.querySelector("h1")?.textContent?.trim(), "状態を見渡すリアクティブ");
    dataLocaleSession.dispose();

    const queryEnOverrideSession = loaded.mountDemoSiteSession(root, {
      locationHref: "https://barineco.github.io/basalt-js/ja/?lang=en",
    });
    assert.equal(dom.window.document.documentElement.lang, "en");
    assert.equal(root.querySelector("h1")?.textContent?.trim(), "Reactive primitives, made observable.");
    const originalReplaceState = dom.window.history.replaceState;
    dom.window.history.replaceState = () => {
      throw new Error("Simulated replaceState SecurityError");
    };
    try {
      const jaToggle = root.querySelector('button[data-action="set-locale-ja"]');
      assert.ok(jaToggle instanceof dom.window.HTMLButtonElement);
      assert.equal(jaToggle.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })), true);
      assert.equal(dom.window.document.documentElement.lang, "ja");
      assert.equal(root.querySelector("h1")?.textContent?.trim(), "状態を見渡すリアクティブ");
    } finally {
      dom.window.history.replaceState = originalReplaceState;
    }
    queryEnOverrideSession.dispose();
    delete dom.window.document.documentElement.dataset.locale;
    dom.window.document.documentElement.lang = "ja-JP";
    const htmlLangSession = loaded.mountDemoSiteSession(root, {
      locationHref: "https://barineco.github.io/basalt-js/",
    });
    assert.equal(dom.window.document.documentElement.lang, "ja");
    assert.equal(root.querySelector("h1")?.textContent?.trim(), "状態を見渡すリアクティブ");
    htmlLangSession.dispose();

    dom.window.document.documentElement.lang = "en";
    const explicitLocaleSession = loaded.mountDemoSiteSession(root, {
      initialLocale: "ja",
      locationHref: "https://barineco.github.io/basalt-js/?lang=en",
    });
    assert.equal(dom.window.document.documentElement.lang, "ja");
    assert.equal(root.querySelector("h1")?.textContent?.trim(), "状態を見渡すリアクティブ");
    explicitLocaleSession.dispose();

    dom.window.document.documentElement.lang = "en";
    assert.deepEqual(drainEvaluationDiagnostics(), []);
    assert.deepEqual(drainLifecycleDiagnostics(), []);
  } finally {
    for (const handle of trackedTimers) realClearTimeout(handle);
    trackedTimers.clear();
    const leftoverEval = drainEvaluationDiagnostics();
    const leftoverLifecycle = drainLifecycleDiagnostics();
    for (const [key, previous] of savedGlobals) {
      restoreGlobalProperty(key, previous);
    }
    dom.window.close();
    rmSync(workDir, { recursive: true, force: true });
    assert.equal(leftoverEval.length, 0, "cleanup must leave zero evaluation diagnostics");
    assert.equal(leftoverLifecycle.length, 0, "cleanup must leave zero lifecycle diagnostics");
  }
};

const verifyStaticServer = async (): Promise<void> => {
  assert.equal(normalizeBasePath(""), "");
  assert.equal(normalizeBasePath("/"), "");
  assert.equal(normalizeBasePath("/basalt-js/"), "/basalt-js");
  assert.equal(normalizeBasePath("basalt-js"), "/basalt-js");
  for (const invalid of [
    "//evil.example",
    "///evil.example",
    "/a//b",
    "/a\r\nb",
    "/a\nb",
    "/a\0b",
    "/a\\b",
    "/a/../b",
    "/a?x=1",
    "/a#frag",
    "/%2e%2e",
  ]) {
    assert.throws(() => normalizeBasePath(invalid), `normalizeBasePath must reject ${JSON.stringify(invalid)}`);
  }

  assert.equal(parsePort(undefined), 4174);
  assert.equal(parsePort(""), 4174);
  assert.equal(parsePort("   "), 4174);
  assert.equal(parsePort("abc"), 4174);
  assert.equal(parsePort("99999"), 4174);
  assert.equal(parsePort("0"), 0);
  assert.equal(parsePort("8080"), 8080);

  const expectedHtml = await readFile(resolve(DIST_DIR, "index.html"), "utf8");
  const expectedJaHtml = await readFile(resolve(DIST_DIR, "ja/index.html"), "utf8");

  const tempDist = mkdtempSync(join(tmpdir(), "basalt-demo-ensure-"));
  try {
    await ensureDemoSiteBuilt(tempDist);
    for (const filename of ["index.html", "ja/index.html", "styles.css", "main.js", ".nojekyll"]) {
      const info = await stat(resolve(tempDist, filename));
      assert.ok(info.isFile(), `ensureDemoSiteBuilt must produce ${filename}`);
    }
    rmSync(resolve(tempDist, "ja/index.html"));
    await ensureDemoSiteBuilt(tempDist);
    const rebuiltJa = await stat(resolve(tempDist, "ja/index.html"));
    assert.ok(rebuiltJa.isFile() && rebuiltJa.size > 0, "ensureDemoSiteBuilt must rebuild when ja/index.html is missing");
  } finally {
    rmSync(tempDist, { recursive: true, force: true });
  }

  const subpathServer = createDemoSiteServer({ distDir: DIST_DIR, basePath: "/basalt-js" });
  await new Promise<void>((resolveListen, rejectListen) => {
    subpathServer.once("error", rejectListen);
    subpathServer.listen(0, "127.0.0.1", resolveListen);
  });
  try {
    const address = subpathServer.address();
    assert.ok(address !== null && typeof address === "object", "subpath server must bind to a TCP port");
    const port = address.port;

    const redirect = await rawHttpRequest(port, "GET", "/basalt-js");
    assert.equal(redirect.statusCode, 302);
    assert.equal(redirect.headers.location, "/basalt-js/");
    assert.equal(redirect.headers["x-content-type-options"], "nosniff");
    assert.equal(redirect.headers["content-length"], "0");

    const methodNotAllowed = await rawHttpRequest(port, "POST", "/basalt-js/");
    assert.equal(methodNotAllowed.statusCode, 405);
    assert.equal(methodNotAllowed.headers.allow, "GET, HEAD");

    const index = await rawHttpRequest(port, "GET", "/basalt-js/");
    assert.equal(index.statusCode, 200);
    assert.ok(String(index.headers["content-type"]).startsWith("text/html"));
    assert.equal(index.body, expectedHtml);

    const jaRedirect = await rawHttpRequest(port, "GET", "/basalt-js/ja");
    assert.equal(jaRedirect.statusCode, 302);
    assert.equal(jaRedirect.headers.location, "/basalt-js/ja/");
    assert.equal(jaRedirect.headers["x-content-type-options"], "nosniff");
    assert.equal(jaRedirect.headers["content-length"], "0");

    const jaIndex = await rawHttpRequest(port, "GET", "/basalt-js/ja/");
    assert.equal(jaIndex.statusCode, 200);
    assert.ok(String(jaIndex.headers["content-type"]).startsWith("text/html"));
    assert.equal(jaIndex.body, expectedJaHtml);

    const jaIndexExplicit = await rawHttpRequest(port, "GET", "/basalt-js/ja/index.html");
    assert.equal(jaIndexExplicit.statusCode, 200);
    assert.equal(jaIndexExplicit.body, expectedJaHtml);

    const headJaIndex = await rawHttpRequest(port, "HEAD", "/basalt-js/ja/");
    assert.equal(headJaIndex.statusCode, 200);
    assert.equal(headJaIndex.body, "");

    assert.equal((await rawHttpRequest(port, "GET", "/basalt-js/ja/styles.css")).statusCode, 404);

    const styles = await rawHttpRequest(port, "GET", "/basalt-js/styles.css");
    assert.equal(styles.statusCode, 200);
    assert.ok(String(styles.headers["content-type"]).startsWith("text/css"));

    const mainJs = await rawHttpRequest(port, "GET", "/basalt-js/main.js");
    assert.equal(mainJs.statusCode, 200);
    assert.ok(String(mainJs.headers["content-type"]).startsWith("text/javascript"));

    const headMain = await rawHttpRequest(port, "HEAD", "/basalt-js/main.js");
    assert.equal(headMain.statusCode, 200);
    assert.equal(headMain.body, "");

    assert.equal((await rawHttpRequest(port, "GET", "/")).statusCode, 404);
    assert.equal((await rawHttpRequest(port, "GET", "/basalt-js/.nojekyll")).statusCode, 404);

    for (const unsafePath of [
      "/basalt-js/../package.json",
      "/basalt-js/%2e%2e/package.json",
      "/basalt-js/..%5cpackage.json",
      "/basalt-js/ja/../package.json",
      "/basalt-js/ja/%2e%2e/package.json",
      "/basalt-js/ja/..%5cpackage.json",
      "/../package.json",
      "/ja/../package.json",
      "/ja/%2e%2e/package.json",
      "/ja/..%5cpackage.json",
      "//:80",
      "/%c0%af",
      "/%252e%252e/package.json",
      "/%00",
    ]) {
      const response = await rawHttpRequest(port, "GET", unsafePath);
      assert.ok(
        response.statusCode === 400 || response.statusCode === 404,
        `expected 400 or 404 for ${unsafePath}, got ${response.statusCode}`,
      );
    }
  } finally {
    await new Promise<void>((resolveClose, rejectClose) => {
      subpathServer.close(error => (error ? rejectClose(error) : resolveClose()));
    });
  }

  const rootServer = createDemoSiteServer({ distDir: DIST_DIR, basePath: "" });
  await new Promise<void>((resolveListen, rejectListen) => {
    rootServer.once("error", rejectListen);
    rootServer.listen(0, "127.0.0.1", resolveListen);
  });
  try {
    const address = rootServer.address();
    assert.ok(address !== null && typeof address === "object", "root server must bind to a TCP port");
    const port = address.port;

    const index = await rawHttpRequest(port, "GET", "/");
    assert.equal(index.statusCode, 200);
    assert.equal(index.body, expectedHtml);

    const jaRedirect = await rawHttpRequest(port, "GET", "/ja");
    assert.equal(jaRedirect.statusCode, 302);
    assert.equal(jaRedirect.headers.location, "/ja/");
    assert.equal(jaRedirect.headers["x-content-type-options"], "nosniff");
    assert.equal(jaRedirect.headers["content-length"], "0");

    const headJaRedirect = await rawHttpRequest(port, "HEAD", "/ja");
    assert.equal(headJaRedirect.statusCode, 302);
    assert.equal(headJaRedirect.headers.location, "/ja/");
    assert.equal(headJaRedirect.body, "");

    const jaQueryRedirect = await rawHttpRequest(port, "GET", "/ja?lang=en");
    assert.equal(jaQueryRedirect.statusCode, 302);
    assert.equal(jaQueryRedirect.headers.location, "/ja/?lang=en");
    assert.equal(jaQueryRedirect.headers["x-content-type-options"], "nosniff");
    assert.equal(jaQueryRedirect.headers["content-length"], "0");

    const jaIndex = await rawHttpRequest(port, "GET", "/ja/");
    assert.equal(jaIndex.statusCode, 200);
    assert.ok(String(jaIndex.headers["content-type"]).startsWith("text/html"));
    assert.equal(jaIndex.body, expectedJaHtml);

    const jaIndexExplicit = await rawHttpRequest(port, "GET", "/ja/index.html");
    assert.equal(jaIndexExplicit.statusCode, 200);
    assert.equal(jaIndexExplicit.body, expectedJaHtml);

    const headJaIndex = await rawHttpRequest(port, "HEAD", "/ja/");
    assert.equal(headJaIndex.statusCode, 200);
    assert.equal(headJaIndex.body, "");

    assert.equal((await rawHttpRequest(port, "GET", "/styles.css")).statusCode, 200);
    assert.equal((await rawHttpRequest(port, "GET", "/main.js")).statusCode, 200);
    assert.equal((await rawHttpRequest(port, "GET", "/.nojekyll")).statusCode, 404);

    const postRoot = await rawHttpRequest(port, "POST", "/");
    assert.equal(postRoot.statusCode, 405);
    assert.equal(postRoot.headers.allow, "GET, HEAD");

    for (const unsafePath of [
      "//:80",
      "/%c0%af",
      "/%252e%252e/package.json",
      "/%00",
      "/../package.json",
      "/ja/../package.json",
      "/ja/%2e%2e/package.json",
      "/ja/..%5cpackage.json",
    ]) {
      const response = await rawHttpRequest(port, "GET", unsafePath);
      assert.ok(
        response.statusCode === 400 || response.statusCode === 404,
        `expected 400 or 404 for root server ${unsafePath}, got ${response.statusCode}`,
      );
    }
  } finally {
    await new Promise<void>((resolveClose, rejectClose) => {
      rootServer.close(error => (error ? rejectClose(error) : resolveClose()));
    });
  }
};

const verifyI18nUrlSafety = (): void => {
  for (const unsafeUrl of [
    "",
    "   ",
    "relative/path?x=1",
    "http://[::1",
    "javascript:alert(1)",
    "javascript:javascript:alert(1)",
    "javascript:alert(1)?lang=ja",
    "blob:https://evil.example/uuid",
    "blob:javascript:alert(1)",
    "data:text/html,hi?lang=ja",
    "about:blank",
    "file:///tmp/index.html?a=1#h",
    "https://example.com//evil.example/path?a=1#h",
    "https://example.com/\\evil.example",
    "https://example.com///evil.example/path",
    "//evil.example/path?a=1#h",
    "/\\evil.example/path",
    "/basalt-js/\r\nx",
  ]) {
    assert.equal(buildLocaleUrl(unsafeUrl, "ja"), undefined, `buildLocaleUrl must reject ${JSON.stringify(unsafeUrl)}`);
    assert.equal(parseLocaleQuery(unsafeUrl), undefined, `parseLocaleQuery must reject ${JSON.stringify(unsafeUrl)}`);
  }
  assert.equal(parseLocaleQuery("https://barineco.github.io/basalt-js/?lang=JA"), "ja");
  assert.equal(parseLocaleQuery("/basalt-js/?lang=%20En%20"), "en");
  assert.equal(parseLocaleQuery("/basalt-js/?lang=fr"), undefined);
  assert.equal(
    buildLocaleUrl("https://barineco.github.io/basalt-js/ja/?view=full#top", "en"),
    "/basalt-js/ja/?view=full&lang=en#top",
  );
  assert.equal(
    buildLocaleUrl("/basalt-js/?a=1#owner-cleanup", "ja"),
    "/basalt-js/?a=1&lang=ja#owner-cleanup",
  );
};

verifyI18nUrlSafety();
await verifyBuildArtifactsAndHygiene();
await verifyInteractiveSiteInJsdom();
await verifyStaticServer();
console.log("demo-site: build artifacts, hygiene, i18n EN/JA switching, all 8 JSX examples, zero diagnostics, bfcache pagehide, cleanup, and server passed");

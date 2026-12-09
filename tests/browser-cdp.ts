import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { build } from "esbuild";
import { compile } from "@barineco/basalt-compiler";

const DEADLINE_MS = 45_000;

const BROWSER_CANDIDATES = [
  "brave-browser",
  "chromium",
  "google-chrome",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

const isAvailable = (candidate: string): boolean =>
  isAbsolute(candidate) ? existsSync(candidate) : spawnSync("which", [candidate]).status === 0;

function resolveBrowser(): string {
  if (process.env.BASALT_BROWSER) return process.env.BASALT_BROWSER;
  for (const candidate of BROWSER_CANDIDATES) {
    if (isAvailable(candidate)) return candidate;
  }
  throw new Error(`no browser found; set BASALT_BROWSER (tried: ${BROWSER_CANDIDATES.join(", ")})`);
}

const fixture = `
export const View = (p) => (
  <div id="app" class={p.theme()}>
    <span id="count">{p.count()}</span>
    <button id="inc" onClick={p.inc}>+1</button>
  </div>
);`;

const mount = `
import { mountDomProjection } from "@barineco/basalt-dom";
import { createRoot, createSignal } from "@barineco/basalt-reactive";
const [count, setCount] = createSignal(0);
const [theme, setTheme] = createSignal("day");
createRoot(() => {
  mountDomProjection({ document });
  document.body.appendChild(View({ count, theme, inc: () => setCount(count() + 1) }));
});
(globalThis as Record<string, unknown>).__mounted = true;
`;

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const stopBrowser = async (browser: ChildProcess | undefined): Promise<void> => {
  if (!browser || browser.pid === undefined || browser.exitCode !== null || browser.signalCode !== null) return;
  await new Promise<void>(resolve => {
    const timer = setTimeout(resolve, 2_000);
    browser.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      if (!browser.kill("SIGTERM")) {
        clearTimeout(timer);
        resolve();
      }
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
};

class Cdp {
  private ws: WebSocket;
  private counter = 0;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private readonly events: { method: string; params: unknown }[] = [];
  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", message => {
      const data = JSON.parse(String(message.data));
      if (data.id !== undefined && this.pending.has(data.id)) {
        const entry = this.pending.get(data.id)!;
        this.pending.delete(data.id);
        data.error ? entry.reject(new Error(data.error.message)) : entry.resolve(data.result);
      } else if (data.method) {
        this.events.push({ method: data.method, params: data.params });
      }
    });
  }
  static async connect(url: string): Promise<Cdp> {
    const ws = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("CDP websocket connection failed")));
    });
    return new Cdp(ws);
  }
  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<unknown> {
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }
  async waitFor(method: string, timeout: number): Promise<void> {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      const index = this.events.findIndex(event => event.method === method);
      if (index >= 0) { this.events.splice(index, 1); return; }
      await sleep(25);
    }
    throw new Error(`CDP event timeout: ${method}`);
  }
  async evaluate(sessionId: string, expression: string): Promise<unknown> {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true }, sessionId) as { result: { value: unknown }; exceptionDetails?: unknown };
    if (result.exceptionDetails) throw new Error(`page evaluation failed: ${JSON.stringify(result.exceptionDetails)}`);
    return result.result.value;
  }
  close(): void { this.ws.close(); }
}

const notReady = (reason: string): never => {
  console.error(`NotReady: ${reason}`);
  process.exit(2);
};

const main = async (): Promise<void> => {
  const deadline = Date.now() + DEADLINE_MS;
  const work = mkdtempSync(join(tmpdir(), "basalt-browser-cdp-"));
  let browser: ChildProcess | undefined;
  let cdp: Cdp | undefined;
  try {
    const page = join(work, "page.ts");
    const code = compile(fixture).code + "\n" + mount;
    writeFileSync(page, code);
    await build({
      entryPoints: [page],
      bundle: true,
      format: "iife",
      outfile: join(work, "bundle.js"),
      nodePaths: [join(process.cwd(), "node_modules")],
      loader: { ".ts": "ts" },
      logLevel: "silent",
    });
    writeFileSync(join(work, "index.html"), `<!doctype html><html><body><script src="./bundle.js"></script></body></html>`);

    try {
      browser = spawn(resolveBrowser(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${join(work, "profile")}`, "about:blank"], { stdio: "ignore" });
    } catch (error) {
      rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      notReady(error instanceof Error ? error.message : "browser executable is unavailable");
    }
    let port = 0;
    while (Date.now() < deadline) {
      try {
        const active = readFileSync(join(work, "profile", "DevToolsActivePort"), "utf8").split("\n");
        if (active[0]) { port = Number(active[0]); break; }
      } catch { }
      await sleep(100);
    }
    if (!port) {
      await stopBrowser(browser);
      rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      notReady("CDP port was not published");
    }
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json() as { webSocketDebuggerUrl: string };
    cdp = await Cdp.connect(version.webSocketDebuggerUrl);
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" }) as { targetId: string };
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true }) as { sessionId: string };
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Runtime.enable", {}, sessionId);
    await cdp.send("Page.navigate", { url: `file://${join(work, "index.html")}` }, sessionId);
    await cdp.waitFor("Page.loadEventFired", 15_000);

    while (Date.now() < deadline) {
      if (await cdp.evaluate(sessionId, "Boolean(globalThis.__mounted)")) break;
      await sleep(100);
    }
    const initial = await cdp.evaluate(sessionId, `JSON.stringify({ app: document.getElementById("app")?.className, count: document.getElementById("count")?.textContent, tag: document.getElementById("inc")?.tagName })`) as string;
    const observed = JSON.parse(initial) as { app: string; count: string; tag: string };
    assert.equal(observed.app, "day", "compiled JSX constructs the final DOM via projection in a real browser");
    assert.equal(observed.count, "0");
    assert.equal(observed.tag, "BUTTON");

    const rect = JSON.parse(await cdp.evaluate(sessionId, `JSON.stringify(document.getElementById("inc").getBoundingClientRect())`) as string) as { x: number; y: number; width: number; height: number };
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: cx, y: cy, button: "left", clickCount: 1 }, sessionId);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: cx, y: cy, button: "left", clickCount: 1 }, sessionId);
    await sleep(200);
    const afterClick = await cdp.evaluate(sessionId, `document.getElementById("count")?.textContent`) as string;
    assert.equal(afterClick, "1", "real click updates the signal via delegated listener and projects to the DOM");

    console.log("browser cdp: interaction path passed");
  } finally {
    cdp?.close();
    await stopBrowser(browser);
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
};

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

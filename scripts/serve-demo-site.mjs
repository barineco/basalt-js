import { access, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDemoSite } from "./build-demo-site.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_DIST_DIR = resolve(REPO_ROOT, "dist");
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 4174;

const REQUIRED_DIST_FILES = ["index.html", "ja/index.html", "styles.css", "main.js", ".nojekyll"];

const ALLOWED_ASSETS = new Map([
  ["index.html", "text/html; charset=utf-8"],
  ["ja/index.html", "text/html; charset=utf-8"],
  ["styles.css", "text/css; charset=utf-8"],
  ["main.js", "text/javascript; charset=utf-8"],
]);

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const UNSAFE_RAW_PATH = /(?:^|\/)\.\.(?:\/|$)|%2e%2e|\\|%5c|%00|\0/i;
const UNSAFE_BASE_PATH = /[\x00-\x1f\x7f\\?#]|\/\/|(?:^|\/)\.\.(?:\/|$)|%2e%2e|%5c|%00/i;

export const normalizeBasePath = (rawBasePath = "") => {
  if (CONTROL_CHARS.test(rawBasePath)) {
    throw new Error("Invalid basePath: control characters are not allowed");
  }
  const trimmed = rawBasePath.trim();
  if (trimmed === "" || trimmed === "/") return "";
  if (UNSAFE_BASE_PATH.test(trimmed)) {
    throw new Error(`Invalid basePath: ${trimmed}`);
  }
  let decoded;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    throw new Error(`Invalid basePath encoding: ${trimmed}`);
  }
  if (UNSAFE_BASE_PATH.test(decoded)) {
    throw new Error(`Invalid decoded basePath: ${trimmed}`);
  }
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  if (withLeading.startsWith("//")) {
    throw new Error(`Invalid basePath: ${trimmed}`);
  }
  const normalized = withLeading.replace(/\/+$/, "");
  if (normalized === "" || normalized.startsWith("//")) {
    throw new Error(`Invalid basePath: ${trimmed}`);
  }
  return normalized;
};

export const parsePort = rawPort => {
  if (rawPort === undefined) return DEFAULT_PORT;
  const trimmed = String(rawPort).trim();
  if (trimmed === "" || !/^\d+$/.test(trimmed)) return DEFAULT_PORT;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : DEFAULT_PORT;
};

export const ensureDemoSiteBuilt = async (distDir = DEFAULT_DIST_DIR) => {
  try {
    for (const filename of REQUIRED_DIST_FILES) {
      await access(resolve(distDir, filename));
    }
  } catch {
    await buildDemoSite({ distDir });
  }
};

const sendText = (response, statusCode, body, headOnly, extraHeaders = {}) => {
  const payload = Buffer.from(body, "utf8");
  response.writeHead(statusCode, {
    "content-type": "text/plain; charset=utf-8",
    "content-length": String(payload.byteLength),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  });
  response.end(headOnly ? undefined : payload);
};

const sendRedirect = (response, location) => {
  response.writeHead(302, {
    location,
    "content-length": "0",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end();
};

export const createDemoSiteServer = (options = {}) => {
  const distDir = options.distDir ?? DEFAULT_DIST_DIR;
  const basePath = normalizeBasePath(options.basePath ?? "");

  return createServer(async (request, response) => {
    const method = request.method ?? "GET";
    const headOnly = method === "HEAD";
    try {
      if (method !== "GET" && !headOnly) {
        sendText(response, 405, "Method Not Allowed", headOnly, { allow: "GET, HEAD" });
        return;
      }

      const rawUrl = request.url ?? "/";
      if (CONTROL_CHARS.test(rawUrl)) {
        sendText(response, 400, "Bad Request", headOnly);
        return;
      }
      const queryIndex = rawUrl.indexOf("?");
      const rawPath = queryIndex >= 0 ? rawUrl.slice(0, queryIndex) : rawUrl;
      const rawQuery = queryIndex >= 0 ? rawUrl.slice(queryIndex) : "";
      if (rawPath.startsWith("//") || UNSAFE_RAW_PATH.test(rawPath)) {
        sendText(response, 400, "Bad Request", headOnly);
        return;
      }

      let decodedPath;
      try {
        decodedPath = decodeURIComponent(rawPath);
      } catch {
        sendText(response, 400, "Bad Request", headOnly);
        return;
      }

      if (decodedPath.startsWith("//") || CONTROL_CHARS.test(decodedPath) || UNSAFE_RAW_PATH.test(decodedPath)) {
        sendText(response, 400, "Bad Request", headOnly);
        return;
      }

      let relativePath;
      if (basePath !== "") {
        if (decodedPath === basePath) {
          sendRedirect(response, `${basePath}/${rawQuery}`);
          return;
        }
        if (!decodedPath.startsWith(`${basePath}/`)) {
          sendText(response, 404, "Not Found", headOnly);
          return;
        }
        relativePath = decodedPath.slice(basePath.length + 1);
      } else {
        if (!decodedPath.startsWith("/")) {
          sendText(response, 400, "Bad Request", headOnly);
          return;
        }
        relativePath = decodedPath.slice(1);
      }

      if (relativePath === "ja") {
        sendRedirect(response, `${basePath}/ja/${rawQuery}`);
        return;
      }

      const assetName = relativePath === ""
        ? "index.html"
        : relativePath === "ja/"
          ? "ja/index.html"
          : relativePath;
      const contentType = ALLOWED_ASSETS.get(assetName);
      if (!contentType) {
        sendText(response, 404, "Not Found", headOnly);
        return;
      }

      try {
        const body = await readFile(resolve(distDir, assetName));
        response.writeHead(200, {
          "content-type": contentType,
          "content-length": String(body.byteLength),
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        });
        response.end(headOnly ? undefined : body);
      } catch {
        sendText(response, 404, "Not Found", headOnly);
      }
    } catch {
      if (!response.headersSent) {
        sendText(response, 500, "Internal Server Error", headOnly);
      } else if (!response.writableEnded) {
        response.end();
      }
    }
  });
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const host = process.env.HOST ?? DEFAULT_HOST;
  const port = parsePort(process.env.PORT);
  const basePath = normalizeBasePath(process.env.BASE_PATH ?? "");
  await ensureDemoSiteBuilt(DEFAULT_DIST_DIR);
  const server = createDemoSiteServer({ distDir: DEFAULT_DIST_DIR, basePath });
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, resolveListen);
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address !== null ? address.port : port;
  const suffix = basePath === "" ? "/" : `${basePath}/`;
  console.log(`Serving BasaltJS demo site at http://${host}:${actualPort}${suffix}`);
}

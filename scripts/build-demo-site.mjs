import { compile } from "@barineco/basalt-compiler";
import { build } from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const createBasaltJsxPlugin = () => ({
  name: "basalt-jsx",
  setup(buildApi) {
    buildApi.onLoad({ filter: /\.tsx$/ }, async args => {
      const source = await readFile(args.path, "utf8");
      return { contents: compile(source, { filename: args.path }).code, loader: "js" };
    });
  },
});

export const buildDemoSite = async (options = {}) => {
  const rootDir = options.rootDir ?? REPO_ROOT;
  const distDir = options.distDir ?? resolve(rootDir, "dist");
  const siteDir = resolve(rootDir, "site");

  await rm(distDir, { recursive: true, force: true });
  await mkdir(resolve(distDir, "ja"), { recursive: true });
  await cp(resolve(siteDir, "index.html"), resolve(distDir, "index.html"));
  await cp(resolve(siteDir, "ja/index.html"), resolve(distDir, "ja/index.html"));
  await cp(resolve(siteDir, "styles.css"), resolve(distDir, "styles.css"));
  await writeFile(resolve(distDir, ".nojekyll"), "", "utf8");
  const result = await build({
    absWorkingDir: rootDir,
    entryPoints: [resolve(siteDir, "main.tsx")],
    outfile: resolve(distDir, "main.js"),
    bundle: true,
    format: "esm",
    target: "es2022",
    plugins: [createBasaltJsxPlugin()],
  });
  if (result.errors.length > 0) {
    throw new Error(`Demo site build failed with ${result.errors.length} errors`);
  }
  return distDir;
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildDemoSite();
}

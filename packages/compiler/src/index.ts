import { transformSync } from "@babel/core";
import jsxDomExpressions from "babel-plugin-jsx-dom-expressions";
import presetTypescript from "@babel/preset-typescript";

export type CompilerResult = { readonly code: string };
export type CompilerOptions = { readonly filename?: string };

export class BasaltCompileError extends Error {
  readonly filename: string;
  constructor(message: string, filename: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "BasaltCompileError";
    this.filename = filename;
  }
}

export function compile(source: string, options: CompilerOptions = {}): CompilerResult {
  const filename = options.filename ?? "input.tsx";
  let result: { readonly code?: string | null } | null;
  try {
    result = transformSync(source, {
      filename,
      babelrc: false,
      configFile: false,
      presets: [[presetTypescript, { onlyRemoveTypeImports: true }]],
      plugins: [[jsxDomExpressions, { moduleName: "@barineco/basalt-dom", generate: "dom" }]],
    });
  } catch (cause) {
    throw new BasaltCompileError(`Failed to compile ${filename}`, filename, { cause });
  }
  if (result?.code == null) {
    throw new BasaltCompileError(`Babel did not produce compiler output for ${filename}`, filename);
  }
  return { code: result.code };
}

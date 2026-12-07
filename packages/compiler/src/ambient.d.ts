declare module "@babel/core" {
  export interface BabelFileResult {
    readonly code?: string | null;
  }
  export function transformSync(code: string, opts?: Record<string, unknown>): BabelFileResult | null;
}

declare module "babel-plugin-jsx-dom-expressions" {
  const plugin: unknown;
  export default plugin;
}

declare module "@babel/preset-typescript" {
  const preset: unknown;
  export default preset;
}

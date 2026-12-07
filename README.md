# BasaltJS

[日本語](./README-ja.md)

Fine-grained reactive UI primitives for the browser, built on the owned-data model of [necoherence](https://github.com/barineco/necoherence).
State flows directly through a dependency graph into a one-way DOM projection; owners scope cleanup of effects, listeners, and requests; out-of-range events, permission violations, and async failures surface as typed values.

Live demo: [English](https://barineco.github.io/basalt-js/) / [日本語](https://barineco.github.io/basalt-js/ja/)

## Quickstart

```sh
npm install @basaltjs/reactive @basaltjs/dom @basaltjs/compiler
```

```tsx
import { createRoot, createSignal } from "@basaltjs/reactive";
import { insert, mountDomProjection } from "@basaltjs/dom";

const Counter = () => {
  const [count, setCount] = createSignal(0);
  const actions = { inc: () => setCount(count() + 1) };
  return <button type="button" onClick={actions.inc}>Count: {count()}</button>;
};

createRoot(() => {
  mountDomProjection({ document });
  insert(document.body, <Counter />);
});
```

Compile JSX / TSX sources with `compile(source, { filename })` from `@basaltjs/compiler`.
See [scripts/build-demo-site.mjs](./scripts/build-demo-site.mjs) for an esbuild plugin example.

## Packages

| Package | Role | Docs |
|---|---|---|
| `@basaltjs/reactive` | Signals, memos, effects, owner lifetimes, context, batching, and permission-checked ordering | [README](./packages/reactive/README.md) / [README-ja](./packages/reactive/README-ja.md) |
| `@basaltjs/dom` | One-way DOM projection, delegated document events, typed event rejection, and request adapters | [README](./packages/dom/README.md) / [README-ja](./packages/dom/README-ja.md) |
| `@basaltjs/compiler` | Babel-based JSX / TSX compiler emitting `@basaltjs/dom` template calls | [README](./packages/compiler/README.md) / [README-ja](./packages/compiler/README-ja.md) |

## Development

Requires Node.js `>= 24.11.0` and pnpm 12.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build:demo
pnpm serve:demo
```

- Local demo: `http://127.0.0.1:4174/` (Japanese at `/ja/`)
- Subpath test: set `BASE_PATH=/basalt-js`
- Demo sources: [`examples/`](./examples/) and [`site/`](./site/)
- Real browser check: `tests/browser-cdp.ts` (Chromium / Brave via CDP)
- Tarball check: `tests/tarball-consumer` verifies pre-packed archives in `vendor/` locally
- Archive rebuild: run `pnpm pack` targeting `vendor/` after building packages

## License

MIT. See [LICENSE](./LICENSE).

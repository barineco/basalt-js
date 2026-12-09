# BasaltJS

[English](./README.md)

[necoherence](https://github.com/barineco/necoherence) の所有データモデルの上に構築した、
ブラウザ向けの細粒度リアクティブ UI プリミティブです。
状態は依存グラフを通じて直接 DOM へ一方向に射影されます。
オーナーがエフェクト・リスナ・リクエストの解放範囲をまとめ、
範囲外イベントや権限違反、非同期の失敗は型付きの値として返ります。

ライブデモ: [日本語](https://barineco.github.io/basalt-js/ja/) / [English](https://barineco.github.io/basalt-js/)

## クイックスタート

```sh
npm install @barineco/basalt-reactive @barineco/basalt-dom @barineco/basalt-compiler
```

```tsx
import { createRoot, createSignal } from "@barineco/basalt-reactive";
import { insert, mountDomProjection } from "@barineco/basalt-dom";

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

JSX / TSX のソースは、`@barineco/basalt-compiler` が提供する
関数 `compile(source, { filename })` で変換します。
組み込み例 ( esbuild プラグイン ) は [scripts/build-demo-site.mjs](./scripts/build-demo-site.mjs) にあります。

## パッケージ

| パッケージ | 役割 | 文書 |
|---|---|---|
| `@barineco/basalt-reactive` | シグナル・メモ・エフェクト、オーナー管理、コンテキスト、バッチ更新、権限付き順序検査 | [日本語](./packages/reactive/README-ja.md) / [English](./packages/reactive/README.md) |
| `@barineco/basalt-dom` | 一方向の DOM 射影、イベント委譲、型付きのイベント拒否、リクエストアダプタ | [日本語](./packages/dom/README-ja.md) / [English](./packages/dom/README.md) |
| `@barineco/basalt-compiler` | Babel で JSX / TSX を `@barineco/basalt-dom` のテンプレート呼び出しへ変換するコンパイラ | [日本語](./packages/compiler/README-ja.md) / [English](./packages/compiler/README.md) |

## 開発

動作環境は Node.js 24.11.0 以降と pnpm 12 です。

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build:demo
pnpm serve:demo
```

- ローカルデモ: `http://127.0.0.1:4174/` ( 日本語版は `/ja/` )
- サブパス確認: 環境変数 `BASE_PATH=/basalt-js` を指定
- デモのソース: [`examples/`](./examples/) と [`site/`](./site/)
- 実ブラウザ検証: `tests/browser-cdp.ts` ( Chromium / Brave の CDP 経由 )
- 配布物検証: `tests/tarball-consumer` で `vendor/` の事前梱包アーカイブをローカル検証
- アーカイブ再生成: ビルド後に出力先へ `vendor/` を指定して `pnpm pack` を実行

## ライセンス

MIT License です。全文は [LICENSE](./LICENSE) にあります。

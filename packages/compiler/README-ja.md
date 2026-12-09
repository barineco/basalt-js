# @barineco/basalt-compiler

[English](./README.md)

BasaltJS 向けの JSX / TSX コンパイラです。

公開関数の `compile` は Babel と
プラグインの `babel-plugin-jsx-dom-expressions` を使い、
JSX を `@barineco/basalt-dom` のテンプレート呼び出しへ変換して、
DOM ランタイム上で動くプレーンな JavaScript を生成します。
変換に要する Babel の依存関係はこのパッケージに含まれるため、
利用側のプロジェクトは `compile` を直接呼び出せます。

```ts
import { compile } from "@barineco/basalt-compiler";

const { code } = compile(source, { filename: "view.tsx" });
```

## ライセンス

MIT License を適用します。本文は [LICENSE](./LICENSE) にあります。

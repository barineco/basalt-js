# @barineco/basalt-dom

[English](./README.md)

BasaltJS 向けに、一方向の DOM 射影とブラウザアダプタを提供するパッケージです。

状態層の `@barineco/basalt-reactive` での変化から DOM コマンドを生成し、
このパッケージがブラウザの `document` へ一方向に射影します。
テンプレート補助関数は、`@barineco/basalt-compiler` が JSX から出力する
呼び出しの実体を担います。
ブラウザアダプタは DOM イベントを状態の版 ( basis ) 付きの観測へ変換し、
非同期リクエストの型付き結果を状態層へ渡します。
利用者の操作は、この単一の経路から状態層へ入ります。

各補助関数は `mountDomProjection` を実行した後のスコープ内で呼び出します。
登録されたノードとハンドラの参照は、リスナの解除時または
オーナースコープの破棄時に自動的に解放されます。

```ts
import { insert, mountDomProjection } from "@barineco/basalt-dom";
import { createRoot } from "@barineco/basalt-reactive";

createRoot(() => {
  mountDomProjection({ document });
  insert(document.body, "ready");
});
```

## ライセンス

MIT License を適用します。本文は [LICENSE](./LICENSE) にあります。

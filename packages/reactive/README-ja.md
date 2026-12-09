# @barineco/basalt-reactive

[English](./README.md)

[necoherence](https://github.com/barineco/necoherence) の所有データモデルの
上に構築した、BasaltJS の依存グラフ型リアクティブ基盤です。

シグナル・メモ・エフェクトを提供し、更新は依存グラフを通じて伝播します。
オーナーが計算の寿命を管理するため、オーナーを破棄すると配下のエフェクトと
リソースがまとめて解放されます。
コンテキストの値はオーナー木に沿って継承されます。
更新順序は宣言した権限 ( permission ) に照らして検査し、
違反は例外経路と分けて型付きの失敗として呼び出し側へ報告します。

関数の `untrack` を使うと、現在有効なオーナーを保ったまま、
外側の計算の購読対象から外して値を読み取れます。
また `createRoot` を有効なオーナーの内側で呼ぶと親へ接続されるため、
親を破棄すると子ルートも同時に破棄されます。

```ts
import { createRoot, createSignal, createMemo, createEffect } from "@barineco/basalt-reactive";

createRoot(() => {
  const [count, setCount] = createSignal(0);
  const doubled = createMemo(() => count() * 2);
  createEffect(() => console.log(doubled()));
  setCount(1);
});
```

## ライセンス

MIT License を適用します。本文は [LICENSE](./LICENSE) にあります。

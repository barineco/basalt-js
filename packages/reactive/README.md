# @barineco/basalt-reactive

[日本語](./README-ja.md)

Dependency-graph reactivity for BasaltJS, built on the owned-data model of
[necoherence](https://github.com/barineco/necoherence).

The package provides signals, memos, and effects whose updates travel
through a dependency graph. Owners scope the lifetime of computations, so
disposal of an owner releases its effects and resources together. Context
values follow the owner tree. Update ordering is checked against declared
permissions, and violations are reported as typed failures rather than
exceptions.

Use `untrack` to read reactive values without subscribing the outer
computation while keeping the active owner intact. Calling `createRoot`
inside an active owner attaches the new root to that parent, so disposing
the parent also disposes the child root.

```ts
import { createRoot, createSignal, createMemo, createEffect } from "@barineco/basalt-reactive";

createRoot(() => {
  const [count, setCount] = createSignal(0);
  const doubled = createMemo(() => count() * 2);
  createEffect(() => console.log(doubled()));
  setCount(1);
});
```

## License

MIT. See [LICENSE](./LICENSE).

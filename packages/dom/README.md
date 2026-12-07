# @basaltjs/dom

[日本語](./README-ja.md)

One-way DOM projection and browser adapters for BasaltJS.

State changes in `@basaltjs/reactive` become DOM commands, and this
package projects them onto a browser document in a single direction.
Its template helpers implement the runtime surface that
`@basaltjs/compiler` emits for JSX. Browser adapters turn DOM events
into basis-bearing observations and drive typed request outcomes, so
interaction enters the state layer through one path.

Call the DOM helper functions inside a scope where `mountDomProjection`
has already been executed. Node and handler references registered through
those helpers are released when listeners are removed or their owner scope
is disposed.

```ts
import { insert, mountDomProjection } from "@basaltjs/dom";
import { createRoot } from "@basaltjs/reactive";

createRoot(() => {
  mountDomProjection({ document });
  insert(document.body, "ready");
});
```

## License

MIT. See [LICENSE](./LICENSE).

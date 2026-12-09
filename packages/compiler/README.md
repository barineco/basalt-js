# @barineco/basalt-compiler

[日本語](./README-ja.md)

JSX and TSX compilation for BasaltJS.

`compile` lowers JSX markup into template calls for
`@barineco/basalt-dom` through Babel with
`babel-plugin-jsx-dom-expressions`, producing plain JavaScript
that runs against the DOM runtime. The compiler owns its Babel
dependencies, so consuming projects call `compile` directly.

```ts
import { compile } from "@barineco/basalt-compiler";

const { code } = compile(source, { filename: "view.tsx" });
```

## License

MIT. See [LICENSE](./LICENSE).

type BasaltChild =
  | Node
  | string
  | number
  | boolean
  | null
  | undefined
  | (() => BasaltChild)
  | readonly BasaltChild[];

type BasaltStyleValue = string | Readonly<Partial<Record<string, string | null>>>;

interface BasaltHtmlAttributes<E extends HTMLElement> {
  readonly id?: string;
  readonly class?: string;
  readonly classList?: Readonly<Record<string, boolean | undefined>>;
  readonly style?: BasaltStyleValue;
  readonly role?: string;
  readonly title?: string;
  readonly tabIndex?: number;
  readonly ref?: (element: E) => void;
  readonly onClick?: (event: MouseEvent) => void;
  readonly children?: BasaltChild;
  readonly [key: `data-${string}`]: string | number | boolean | undefined;
  readonly [key: `aria-${string}`]: string | number | boolean | undefined;
}

interface BasaltAnchorAttributes extends BasaltHtmlAttributes<HTMLAnchorElement> {
  readonly href?: string;
  readonly rel?: string;
  readonly target?: string;
}

interface BasaltButtonAttributes extends BasaltHtmlAttributes<HTMLButtonElement> {
  readonly type?: "button" | "submit" | "reset";
  readonly disabled?: boolean;
  readonly "bool:disabled"?: boolean;
}

declare namespace JSX {
  type Element = Node;

  interface ElementChildrenAttribute {
    readonly children: unknown;
  }

  interface IntrinsicElements {
    readonly a: BasaltAnchorAttributes;
    readonly aside: BasaltHtmlAttributes<HTMLElement>;
    readonly button: BasaltButtonAttributes;
    readonly code: BasaltHtmlAttributes<HTMLElement>;
    readonly dd: BasaltHtmlAttributes<HTMLElement>;
    readonly div: BasaltHtmlAttributes<HTMLDivElement>;
    readonly dl: BasaltHtmlAttributes<HTMLDListElement>;
    readonly dt: BasaltHtmlAttributes<HTMLElement>;
    readonly footer: BasaltHtmlAttributes<HTMLElement>;
    readonly h1: BasaltHtmlAttributes<HTMLHeadingElement>;
    readonly h2: BasaltHtmlAttributes<HTMLHeadingElement>;
    readonly h3: BasaltHtmlAttributes<HTMLHeadingElement>;
    readonly header: BasaltHtmlAttributes<HTMLElement>;
    readonly li: BasaltHtmlAttributes<HTMLLIElement>;
    readonly main: BasaltHtmlAttributes<HTMLElement>;
    readonly nav: BasaltHtmlAttributes<HTMLElement>;
    readonly p: BasaltHtmlAttributes<HTMLParagraphElement>;
    readonly section: BasaltHtmlAttributes<HTMLElement>;
    readonly span: BasaltHtmlAttributes<HTMLSpanElement>;
    readonly ul: BasaltHtmlAttributes<HTMLUListElement>;
  }
}

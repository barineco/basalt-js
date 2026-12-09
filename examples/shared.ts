import { insert } from "@barineco/basalt-dom";
import { DEFAULT_LOCALE, type Locale, type LocalizedText } from "./i18n.ts";

export type DemoGroup = "Reactivity" | "Ownership" | "DOM & Adapters";

export const DEMO_GROUP_LABELS: Readonly<Record<DemoGroup, LocalizedText>> = {
  Reactivity: { en: "Reactivity", ja: "リアクティビティ" },
  Ownership: { en: "Ownership", ja: "Owner 管理" },
  "DOM & Adapters": { en: "DOM & Adapters", ja: "DOM とアダプタ" },
};

export interface DemoMountContext {
  readonly locale: () => Locale;
}

export interface DemoMountHandle {
  reset(): void;
}

export interface DemoDefinition {
  readonly id: string;
  readonly index: string;
  readonly group: DemoGroup;
  readonly title: LocalizedText;
  readonly description: LocalizedText;
  readonly primitives: readonly string[];
  mount(content: HTMLElement, context?: DemoMountContext): DemoMountHandle;
}

export const DEMO_GROUPS: readonly DemoGroup[] = [
  "Reactivity",
  "Ownership",
  "DOM & Adapters",
];

export const readLocale = (context?: DemoMountContext): Locale =>
  context ? context.locale() : DEFAULT_LOCALE;

export const attachDemoView = (parent: HTMLElement, view: Node): void => {
  const placed = insert(parent, view);
  if (placed === undefined) {
    throw new Error("Failed to insert demo view into container");
  }
};

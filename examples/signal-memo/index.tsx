import { batch, createEffect, createMemo, createSignal } from "@barineco/basalt-reactive";
import { pickText, type LocalizedText } from "../i18n.ts";
import { attachDemoView, readLocale, type DemoDefinition } from "../shared.ts";

const TEXT: {
  readonly reset: LocalizedText;
  readonly count: LocalizedText;
  readonly doubled: LocalizedText;
  readonly parity: LocalizedText;
  readonly doubledEffects: LocalizedText;
  readonly parityEffects: LocalizedText;
  readonly even: LocalizedText;
  readonly odd: LocalizedText;
} = {
  reset: { en: "Reset", ja: "リセット" },
  count: { en: "count", ja: "count" },
  doubled: { en: "doubled", ja: "doubled" },
  parity: { en: "parity", ja: "parity" },
  doubledEffects: { en: "doubledEffects", ja: "doubled の Effect 回数" },
  parityEffects: { en: "parityEffects", ja: "parity の Effect 回数" },
  even: { en: "even", ja: "偶数" },
  odd: { en: "odd", ja: "奇数" },
};

export const signalMemoDemo: DemoDefinition = {
  id: "signal-memo",
  index: "01",
  group: "Reactivity",
  title: {
    en: "Signal and memo",
    ja: "Signal と Memo",
  },
  description: {
    en: "Derived memos compare outputs by value. Adding 2 updates doubled while parity stays unchanged, skipping downstream parity effects.",
    ja: "Memo は計算結果を値で比較します。+2 を押すと doubled は更新されますが、偶奇 ( parity ) は変わらないため、parity 側の Effect は再実行されません。",
  },
  primitives: ["createSignal", "createMemo", "createEffect"],
  mount(content, context) {
    const t = (text: LocalizedText): string => pickText(readLocale(context), text);
    const [count, setCount] = createSignal(1);
    const doubled = createMemo(() => count() * 2);
    const parity = createMemo<"even" | "odd">(() => (count() % 2 === 0 ? "even" : "odd"));
    const [lastDoubled, setLastDoubled] = createSignal(2);
    const [lastParity, setLastParity] = createSignal<"even" | "odd">("odd");
    const [doubledEffects, setDoubledEffects] = createSignal(0);
    const [parityEffects, setParityEffects] = createSignal(0);
    let doubledRuns = 0;
    let parityRuns = 0;

    createEffect(() => {
      setLastDoubled(doubled());
      doubledRuns += 1;
      setDoubledEffects(doubledRuns);
    });

    createEffect(() => {
      setLastParity(parity());
      parityRuns += 1;
      setParityEffects(parityRuns);
    });

    const stepCount = (delta: number): void => {
      setCount(count() + delta);
    };

    const reset = (): void => {
      batch(() => {
        setCount(1);
      });
      doubledRuns = 1;
      parityRuns = 1;
      batch(() => {
        setLastDoubled(doubled());
        setLastParity(parity());
        setDoubledEffects(1);
        setParityEffects(1);
      });
    };

    const actions = {
      addOne: (): void => stepCount(1),
      addTwo: (): void => stepCount(2),
      subOne: (): void => stepCount(-1),
      reset,
    };

    attachDemoView(
      content,
      <div class="demo-work">
        <div class="demo-actions">
          <button type="button" data-action="add-one" onClick={actions.addOne}>+1</button>
          <button type="button" data-action="add-two" onClick={actions.addTwo}>+2</button>
          <button type="button" data-action="sub-one" onClick={actions.subOne}>-1</button>
          <button type="button" class="action-quiet" data-action="reset" onClick={actions.reset}>{t(TEXT.reset)}</button>
        </div>
        <dl class="state-list">
          <div class="state-row">
            <dt>{t(TEXT.count)}</dt>
            <dd data-field="count">{count()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.doubled)}</dt>
            <dd data-field="doubled">{lastDoubled()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.parity)}</dt>
            <dd data-field="parity" data-state={lastParity()}>{lastParity() === "even" ? t(TEXT.even) : t(TEXT.odd)}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.doubledEffects)}</dt>
            <dd data-field="doubled-effects">{doubledEffects()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.parityEffects)}</dt>
            <dd data-field="parity-effects">{parityEffects()}</dd>
          </div>
        </dl>
      </div>,
    );

    return { reset };
  },
};

import { delegateEvents } from "@barineco/basalt-dom";
import { batch, createSignal } from "@barineco/basalt-reactive";
import { pickText, type LocalizedText } from "../i18n.ts";
import { attachDemoView, readLocale, type DemoDefinition } from "../shared.ts";

const SCALE_MAX = 10;

type LastActionKind = "idle" | "increase" | "decrease";

const ACTION_LABELS: Readonly<Record<LastActionKind, LocalizedText>> = {
  idle: { en: "idle", ja: "待機中" },
  increase: { en: "increase", ja: "増やす" },
  decrease: { en: "decrease", ja: "減らす" },
};

const TEXT: {
  readonly increase: LocalizedText;
  readonly decrease: LocalizedText;
  readonly reset: LocalizedText;
  readonly count: LocalizedText;
  readonly lastAction: LocalizedText;
  readonly listener: LocalizedText;
  readonly listenerValue: LocalizedText;
  readonly scale: LocalizedText;
} = {
  increase: { en: "Increase", ja: "増やす" },
  decrease: { en: "Decrease", ja: "減らす" },
  reset: { en: "Reset", ja: "リセット" },
  count: { en: "count", ja: "カウント" },
  lastAction: { en: "lastAction", ja: "直前の操作" },
  listener: { en: "listener", ja: "リスナ" },
  listenerValue: {
    en: "shared document click (3 buttons)",
    ja: "document の click を 3 ボタンで共有",
  },
  scale: { en: "scale (0..10)", ja: "ゲージ ( 0..10 )" },
};

export const delegatedEventDemo: DemoDefinition = {
  id: "delegated-event",
  index: "06",
  group: "DOM & Adapters",
  title: {
    en: "Delegated event",
    ja: "イベント委譲",
  },
  description: {
    en: "Compiled JSX click handlers share one click listener attached to the Document, updating a hairline bar through setStyleProperty.",
    ja: "コンパイル済み JSX のクリックハンドラは、document に登録した 1 つの click リスナを共有します。ボタンを押すと、setStyleProperty でバーの幅を直接更新します。",
  },
  primitives: ["delegateEvents", "addEventListener", "setStyleProperty"],
  mount(content, context) {
    const t = (text: LocalizedText): string => pickText(readLocale(context), text);
    delegateEvents(["click"], content.ownerDocument ?? document);
    const [count, setCount] = createSignal(0);
    const [lastAction, setLastAction] = createSignal<LastActionKind>("idle");

    const progressPercent = (): string => `${Math.max(0, Math.min(SCALE_MAX, count())) * 10}%`;

    const increase = (): void => {
      batch(() => {
        setCount(count() + 1);
        setLastAction("increase");
      });
    };

    const decrease = (): void => {
      batch(() => {
        setCount(count() - 1);
        setLastAction("decrease");
      });
    };

    const reset = (): void => {
      batch(() => {
        setCount(0);
        setLastAction("idle");
      });
    };

    const actions = {
      increase,
      decrease,
      reset,
    };

    attachDemoView(
      content,
      <div class="demo-work">
        <div class="demo-actions">
          <button type="button" data-action="increase" onClick={actions.increase}>{t(TEXT.increase)}</button>
          <button type="button" data-action="decrease" onClick={actions.decrease}>{t(TEXT.decrease)}</button>
          <button type="button" class="action-quiet" data-action="reset" onClick={actions.reset}>{t(TEXT.reset)}</button>
        </div>
        <div class="progress-track" aria-hidden="true">
          <div class="progress-fill" data-field="progress-bar" style={{ width: progressPercent() }} />
        </div>
        <dl class="state-list">
          <div class="state-row">
            <dt>{t(TEXT.count)}</dt>
            <dd data-field="count">{count()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.lastAction)}</dt>
            <dd data-field="last-action" data-state={lastAction()}>{t(ACTION_LABELS[lastAction()])}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.listener)}</dt>
            <dd data-field="listener">{t(TEXT.listenerValue)}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.scale)}</dt>
            <dd data-field="progress">{progressPercent()}</dd>
          </div>
        </dl>
      </div>,
    );

    return { reset };
  },
};

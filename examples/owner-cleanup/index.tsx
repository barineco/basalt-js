import { addEventListener } from "@barineco/basalt-dom";
import { batch, createEffect, createRoot, createSignal, getOwner, onCleanup } from "@barineco/basalt-reactive";
import { pickText, type LocalizedText } from "../i18n.ts";
import { attachDemoView, readLocale, type DemoDefinition } from "../shared.ts";

const OWNER_EVENT = "demo-owner-event";

const TEXT: {
  readonly trigger: LocalizedText;
  readonly dispose: LocalizedText;
  readonly remount: LocalizedText;
  readonly reset: LocalizedText;
  readonly status: LocalizedText;
  readonly active: LocalizedText;
  readonly disposed: LocalizedText;
  readonly effectRuns: LocalizedText;
  readonly eventRuns: LocalizedText;
  readonly cleanups: LocalizedText;
} = {
  trigger: { en: "Trigger source & event", ja: "値を更新して発火" },
  dispose: { en: "Dispose owner", ja: "破棄" },
  remount: { en: "Remount owner", ja: "再マウント" },
  reset: { en: "Reset", ja: "リセット" },
  status: { en: "status", ja: "状態" },
  active: { en: "active", ja: "有効" },
  disposed: { en: "disposed", ja: "破棄済み" },
  effectRuns: { en: "effectRuns", ja: "Effect の実行回数" },
  eventRuns: { en: "eventRuns", ja: "リスナ実行回数" },
  cleanups: { en: "cleanups", ja: "クリーンアップ回数" },
};

export const ownerCleanupDemo: DemoDefinition = {
  id: "owner-cleanup",
  index: "04",
  group: "Ownership",
  title: {
    en: "Owner cleanup",
    ja: "Owner のクリーンアップ",
  },
  description: {
    en: "Disposing a child owner tears down its effect and removes its projected event listener without double-disposal diagnostics, allowing clean remounts.",
    ja: "子 Owner を破棄すると、配下の Effect とイベントリスナがまとめて解除されます。二重破棄の診断も 0 件のまま、再マウントして動かせます。",
  },
  primitives: ["createRoot", "onCleanup", "createEffect"],
  mount(content, context) {
    const t = (text: LocalizedText): string => pickText(readLocale(context), text);
    const hostOwner = getOwner();
    const [source, setSource] = createSignal(0);
    const [observedSource, setObservedSource] = createSignal(0);
    const [active, setActive] = createSignal(true);
    const [effectRuns, setEffectRuns] = createSignal(0);
    const [eventRuns, setEventRuns] = createSignal(0);
    const [cleanups, setCleanups] = createSignal(0);
    let effectCount = 0;
    let eventCount = 0;
    let cleanupCount = 0;

    const onOwnerEvent = (): void => {
      eventCount += 1;
      setEventRuns(eventCount);
    };

    createEffect(() => {
      if (!active()) return;
      createRoot(() => {
        createEffect(() => {
          setObservedSource(source());
          effectCount += 1;
          setEffectRuns(effectCount);
        });
        addEventListener(content, OWNER_EVENT, onOwnerEvent, false);
        onCleanup(() => {
          cleanupCount += 1;
          if (hostOwner?.state === "alive") setCleanups(cleanupCount);
        });
      });
    });

    const trigger = (): void => {
      setSource(source() + 1);
      const EventConstructor = content.ownerDocument.defaultView?.Event ?? Event;
      const delivered = content.dispatchEvent(new EventConstructor(OWNER_EVENT));
      if (!delivered) {
        throw new Error("Owner demo event was unexpectedly cancelled");
      }
    };

    const disposeChild = (): void => {
      if (!active()) return;
      setActive(false);
    };

    const remountChild = (): void => {
      if (active()) return;
      setActive(true);
    };

    const reset = (): void => {
      setActive(false);
      effectCount = 0;
      eventCount = 0;
      cleanupCount = 0;
      batch(() => {
        setSource(0);
        setObservedSource(0);
        setEffectRuns(0);
        setEventRuns(0);
        setCleanups(0);
      });
      setActive(true);
    };

    const actions = {
      trigger,
      disposeChild,
      remountChild,
      reset,
    };

    attachDemoView(
      content,
      <div class="demo-work">
        <div class="demo-actions">
          <button type="button" data-action="trigger" onClick={actions.trigger}>{t(TEXT.trigger)}</button>
          <button type="button" data-action="dispose" bool:disabled={!active()} onClick={actions.disposeChild}>{t(TEXT.dispose)}</button>
          <button type="button" data-action="remount" bool:disabled={active()} onClick={actions.remountChild}>{t(TEXT.remount)}</button>
          <button type="button" class="action-quiet" data-action="reset" onClick={actions.reset}>{t(TEXT.reset)}</button>
        </div>
        <dl class="state-list" data-source={observedSource()}>
          <div class="state-row">
            <dt>{t(TEXT.status)}</dt>
            <dd
              data-field="status"
              data-state={active() ? "active" : "disposed"}
              classList={{ "is-muted": !active() }}
            >
              {active() ? t(TEXT.active) : t(TEXT.disposed)}
            </dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.effectRuns)}</dt>
            <dd data-field="effect-runs">{effectRuns()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.eventRuns)}</dt>
            <dd data-field="event-runs">{eventRuns()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.cleanups)}</dt>
            <dd data-field="cleanups">{cleanups()}</dd>
          </div>
        </dl>
      </div>,
    );

    return { reset };
  },
};

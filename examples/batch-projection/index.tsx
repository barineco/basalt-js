import { batch, createEffect, createSignal } from "@barineco/basalt-reactive";
import { pickText, type LocalizedText } from "../i18n.ts";
import { attachDemoView, readLocale, type DemoDefinition } from "../shared.ts";

const MAX_HISTORY = 5;

const TEXT: {
  readonly applyBatch: LocalizedText;
  readonly applyUnbatched: LocalizedText;
  readonly reset: LocalizedText;
  readonly pair: LocalizedText;
  readonly signalWrites: LocalizedText;
  readonly projections: LocalizedText;
  readonly recent: LocalizedText;
} = {
  applyBatch: { en: "Apply 3-write batch", ja: "まとめて 3 回更新" },
  applyUnbatched: { en: "Apply 3 unbatched", ja: "個別に 3 回更新" },
  reset: { en: "Reset", ja: "リセット" },
  pair: { en: "left / right", ja: "left / right" },
  signalWrites: { en: "signalWrites", ja: "書き込み回数" },
  projections: { en: "projections", ja: "DOM 反映回数" },
  recent: { en: "recent (max 5)", ja: "直近の履歴 ( 最大 5 件 )" },
};

export const batchProjectionDemo: DemoDefinition = {
  id: "batch-projection",
  index: "03",
  group: "Reactivity",
  title: {
    en: "Batch projection",
    ja: "バッチ更新",
  },
  description: {
    en: "Three distinct signal writes inside batch trigger a single DOM projection. The unbatched button performs the same three writes immediately.",
    ja: "batch の中で 3 回 Signal を書き換えても、DOM への反映は 1 回にまとまります。個別に更新した場合は、書き込みのたびに 1 回ずつ、計 3 回反映されます。",
  },
  primitives: ["batch", "createSignal", "createEffect"],
  mount(content, context) {
    const t = (text: LocalizedText): string => pickText(readLocale(context), text);
    const [left, setLeft] = createSignal(0);
    const [right, setRight] = createSignal(0);
    const [pair, setPair] = createSignal("0 / 0");
    const [signalWrites, setSignalWrites] = createSignal(0);
    const [projections, setProjections] = createSignal(0);
    const [history, setHistory] = createSignal("0/0");
    let step = 0;
    let projectionCount = 0;
    let recentHistory: string[] = [];

    createEffect(() => {
      const currentLeft = left();
      const currentRight = right();
      const label = `${currentLeft} / ${currentRight}`;
      const compact = `${currentLeft}/${currentRight}`;
      projectionCount += 1;
      recentHistory = [...recentHistory, compact].slice(-MAX_HISTORY);
      setPair(label);
      setProjections(projectionCount);
      setHistory(recentHistory.join(" -> "));
    });

    const writeThree = (): void => {
      step += 1;
      const base = step * 3;
      setLeft(base - 2);
      setRight(base - 1);
      setLeft(base);
    };

    const applyBatch = (): void => {
      batch(writeThree);
      setSignalWrites(signalWrites() + 3);
    };

    const applyUnbatched = (): void => {
      writeThree();
      setSignalWrites(signalWrites() + 3);
    };

    const reset = (): void => {
      step = 0;
      batch(() => {
        setLeft(0);
        setRight(0);
      });
      projectionCount = 1;
      recentHistory = ["0/0"];
      batch(() => {
        setPair("0 / 0");
        setSignalWrites(0);
        setProjections(1);
        setHistory("0/0");
      });
    };

    const actions = {
      applyBatch,
      applyUnbatched,
      reset,
    };

    attachDemoView(
      content,
      <div class="demo-work">
        <div class="demo-actions">
          <button type="button" data-action="apply-batch" onClick={actions.applyBatch}>{t(TEXT.applyBatch)}</button>
          <button type="button" data-action="apply-unbatched" onClick={actions.applyUnbatched}>{t(TEXT.applyUnbatched)}</button>
          <button type="button" class="action-quiet" data-action="reset" onClick={actions.reset}>{t(TEXT.reset)}</button>
        </div>
        <dl class="state-list">
          <div class="state-row">
            <dt>{t(TEXT.pair)}</dt>
            <dd data-field="pair">{pair()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.signalWrites)}</dt>
            <dd data-field="signal-writes">{signalWrites()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.projections)}</dt>
            <dd data-field="projections">{projections()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.recent)}</dt>
            <dd data-field="history">{history()}</dd>
          </div>
        </dl>
      </div>,
    );

    return { reset };
  },
};

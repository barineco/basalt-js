import { batch, createEffect, createSignal, untrack } from "@barineco/basalt-reactive";
import { pickText, type LocalizedText } from "../i18n.ts";
import { attachDemoView, readLocale, type DemoDefinition } from "../shared.ts";

const TEXT: {
  readonly bumpTracked: LocalizedText;
  readonly changeStep: LocalizedText;
  readonly reset: LocalizedText;
  readonly tracked: LocalizedText;
  readonly step: LocalizedText;
  readonly capturedStep: LocalizedText;
  readonly sampledSum: LocalizedText;
  readonly effectRuns: LocalizedText;
} = {
  bumpTracked: { en: "Bump tracked (+1)", ja: "tracked を +1" },
  changeStep: { en: "Change untracked step (+5)", ja: "step を +5 ( 非購読 )" },
  reset: { en: "Reset", ja: "リセット" },
  tracked: { en: "tracked", ja: "tracked" },
  step: { en: "step (untracked)", ja: "step ( 非購読 )" },
  capturedStep: { en: "capturedStep", ja: "取り込み済みの step" },
  sampledSum: { en: "sampledSum", ja: "取り込み時の合計" },
  effectRuns: { en: "effectRuns", ja: "Effect の実行回数" },
};

export const untrackReadDemo: DemoDefinition = {
  id: "untrack-read",
  index: "02",
  group: "Reactivity",
  title: {
    en: "Untracked read",
    ja: "untrack での読み取り",
  },
  description: {
    en: "An effect subscribes to tracked while reading step inside untrack. Changing step alone leaves the effect idle until tracked changes.",
    ja: "Effect は tracked を購読し、step は untrack の中で読み取ります。step だけを変えても Effect は動かず、次に tracked が更新されたタイミングで新しい step が取り込まれます。",
  },
  primitives: ["untrack", "createSignal", "createEffect"],
  mount(content, context) {
    const t = (text: LocalizedText): string => pickText(readLocale(context), text);
    const [tracked, setTracked] = createSignal(1);
    const [step, setStep] = createSignal(10);
    const [capturedStep, setCapturedStep] = createSignal(10);
    const [sampledTotal, setSampledTotal] = createSignal(11);
    const [effectRuns, setEffectRuns] = createSignal(0);
    let runs = 0;

    createEffect(() => {
      const currentTracked = tracked();
      const currentStep = untrack(() => step());
      runs += 1;
      setCapturedStep(currentStep);
      setSampledTotal(currentTracked + currentStep);
      setEffectRuns(runs);
    });

    const bumpTracked = (): void => {
      setTracked(tracked() + 1);
    };

    const changeStep = (): void => {
      setStep(step() + 5);
    };

    const reset = (): void => {
      batch(() => {
        setStep(10);
        setTracked(1);
      });
      runs = 1;
      batch(() => {
        setCapturedStep(10);
        setSampledTotal(11);
        setEffectRuns(1);
      });
    };

    const actions = {
      bumpTracked,
      changeStep,
      reset,
    };

    attachDemoView(
      content,
      <div class="demo-work">
        <div class="demo-actions">
          <button type="button" data-action="bump-tracked" onClick={actions.bumpTracked}>{t(TEXT.bumpTracked)}</button>
          <button type="button" data-action="change-step" onClick={actions.changeStep}>{t(TEXT.changeStep)}</button>
          <button type="button" class="action-quiet" data-action="reset" onClick={actions.reset}>{t(TEXT.reset)}</button>
        </div>
        <dl class="state-list">
          <div class="state-row">
            <dt>{t(TEXT.tracked)}</dt>
            <dd data-field="tracked">{tracked()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.step)}</dt>
            <dd data-field="step">{step()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.capturedStep)}</dt>
            <dd data-field="captured-step">{capturedStep()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.sampledSum)}</dt>
            <dd data-field="sampled-sum">{sampledTotal()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.effectRuns)}</dt>
            <dd data-field="effect-runs">{effectRuns()}</dd>
          </div>
        </dl>
      </div>,
    );

    return { reset };
  },
};

import { createContext, createEffect, createRoot, createSignal, getOwner, onCleanup, provideContext, useContext } from "@barineco/basalt-reactive";
import { pickText, type LocalizedText } from "../i18n.ts";
import { attachDemoView, readLocale, type DemoDefinition } from "../shared.ts";

const paletteContext = createContext("default");

const TEXT: {
  readonly mountInner: LocalizedText;
  readonly disposeInner: LocalizedText;
  readonly reset: LocalizedText;
  readonly defaultLabel: LocalizedText;
  readonly outerLabel: LocalizedText;
  readonly innerLabel: LocalizedText;
  readonly readLabel: LocalizedText;
  readonly innerDisposals: LocalizedText;
  readonly unmounted: LocalizedText;
} = {
  mountInner: { en: "Mount inner owner", ja: "子 Owner をマウント" },
  disposeInner: { en: "Dispose inner owner", ja: "子 Owner を破棄" },
  reset: { en: "Reset", ja: "リセット" },
  defaultLabel: { en: "default", ja: "既定値" },
  outerLabel: { en: "outer", ja: "親 Owner" },
  innerLabel: { en: "inner", ja: "子 Owner" },
  readLabel: { en: "read", ja: "現在の読み取り値" },
  innerDisposals: { en: "innerDisposals", ja: "子 Owner の破棄回数" },
  unmounted: { en: "unmounted", ja: "未マウント" },
};

export const contextRecoveryDemo: DemoDefinition = {
  id: "context-recovery",
  index: "05",
  group: "Ownership",
  title: {
    en: "Context recovery",
    ja: "Context の上書きと復帰",
  },
  description: {
    en: "An inner owner shadows the outer slate value with moss. Disposing the inner owner restores reads to slate instead of the default fallback.",
    ja: "子 Owner で親の slate を moss に上書きします。子 Owner を破棄すると、既定値 ( default ) には戻らず、親の slate へ復帰します。",
  },
  primitives: ["createContext", "provideContext", "useContext"],
  mount(content, context) {
    const t = (text: LocalizedText): string => pickText(readLocale(context), text);
    const hostOwner = getOwner();
    const defaultPalette = useContext(paletteContext);
    const [shadowMounted, setShadowMounted] = createSignal(false);
    const [outerValue, setOuterValue] = createSignal(defaultPalette);
    const [innerValue, setInnerValue] = createSignal("unmounted");
    const [activeRead, setActiveRead] = createSignal(defaultPalette);
    const [innerDisposals, setInnerDisposals] = createSignal(0);
    let disposalCount = 0;

    createRoot(() => {
      provideContext(paletteContext, "slate");
      setOuterValue(useContext(paletteContext));

      createEffect(() => {
        if (shadowMounted()) {
          const shadowed = createRoot(() => {
            provideContext(paletteContext, "moss");
            onCleanup(() => {
              disposalCount += 1;
              if (hostOwner?.state === "alive") setInnerDisposals(disposalCount);
            });
            return useContext(paletteContext);
          });
          setInnerValue(shadowed);
          setActiveRead(shadowed);
        } else {
          setInnerValue("unmounted");
          setActiveRead(useContext(paletteContext));
        }
      });
    });

    const mountInner = (): void => {
      if (shadowMounted()) return;
      setShadowMounted(true);
    };

    const disposeInner = (): void => {
      if (!shadowMounted()) return;
      setShadowMounted(false);
    };

    const reset = (): void => {
      setShadowMounted(false);
      disposalCount = 0;
      setInnerDisposals(0);
    };

    const actions = {
      mountInner,
      disposeInner,
      reset,
    };

    attachDemoView(
      content,
      <div class="demo-work">
        <div class="demo-actions">
          <button type="button" data-action="mount-inner" bool:disabled={shadowMounted()} onClick={actions.mountInner}>{t(TEXT.mountInner)}</button>
          <button type="button" data-action="dispose-inner" bool:disabled={!shadowMounted()} onClick={actions.disposeInner}>{t(TEXT.disposeInner)}</button>
          <button type="button" class="action-quiet" data-action="reset" onClick={actions.reset}>{t(TEXT.reset)}</button>
        </div>
        <dl class="state-list">
          <div class="state-row">
            <dt>{t(TEXT.defaultLabel)}</dt>
            <dd data-field="default">{defaultPalette}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.outerLabel)}</dt>
            <dd data-field="outer">{outerValue()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.innerLabel)}</dt>
            <dd data-field="inner" data-state={innerValue()}>
              {innerValue() === "unmounted" ? t(TEXT.unmounted) : innerValue()}
            </dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.readLabel)}</dt>
            <dd data-field="read">{activeRead()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.innerDisposals)}</dt>
            <dd data-field="disposals">{innerDisposals()}</dd>
          </div>
        </dl>
      </div>,
    );

    return { reset };
  },
};

import { createBrowserRequestAdapter, type BrowserHttpFetchLike, type BrowserRequest } from "@barineco/basalt-dom";
import {
  batch,
  createSignal,
  onCleanup,
  type AdapterSignal,
  type ExecutionHandle,
  type RequestFootprint,
  type RequestIdentity,
} from "@barineco/basalt-reactive";
import { FetchHttpAdapter } from "necoherence-http-adapter";
import { pickText, type Locale, type LocalizedText } from "../i18n.ts";
import { attachDemoView, readLocale, type DemoDefinition } from "../shared.ts";

interface AbortSignalLike {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void, options?: { readonly once?: boolean }): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

type DetailState =
  | { readonly kind: "none" }
  | { readonly kind: "awaiting" }
  | { readonly kind: "completed" }
  | { readonly kind: "cancelled"; readonly handleValue: string }
  | { readonly kind: "resetAfterSettlement" }
  | { readonly kind: "failed"; readonly tag: string; readonly detail: string };

const TEXT: {
  readonly run: LocalizedText;
  readonly cancel: LocalizedText;
  readonly reset: LocalizedText;
  readonly state: LocalizedText;
  readonly detail: LocalizedText;
  readonly hostRecord: LocalizedText;
  readonly releaseNone: LocalizedText;
  readonly releasePending: LocalizedText;
} = {
  run: { en: "Run failing request", ja: "失敗するリクエストを実行" },
  cancel: { en: "Cancel request", ja: "キャンセル" },
  reset: { en: "Reset", ja: "リセット" },
  state: { en: "state", ja: "状態" },
  detail: { en: "detail", ja: "詳細" },
  hostRecord: { en: "hostRecord", ja: "解放判定" },
  releaseNone: { en: "none", ja: "なし" },
  releasePending: { en: "pending", ja: "保留中" },
};

const formatDetail = (locale: Locale, state: DetailState): string => {
  switch (state.kind) {
    case "none":
      return locale === "ja" ? "まだ結果はありません" : "no outcome yet";
    case "awaiting":
      return locale === "ja" ? "応答を待っています..." : "awaiting adapter settlement";
    case "completed":
      return locale === "ja" ? "完了" : "completed";
    case "cancelled":
      return locale === "ja"
        ? `キャンセル済み ( ハンドル ${state.handleValue} )`
        : `cancelled handle ${state.handleValue}`;
    case "resetAfterSettlement":
      return locale === "ja" ? "確定後にリセット済み" : "reset after settlement";
    case "failed":
      return `${state.tag}: ${state.detail}`;
    default: {
      const exhaustive: never = state;
      throw new Error(`Unexpected detail state: ${String(exhaustive)}`);
    }
  }
};

const formatRelease = (locale: Locale, value: string): string => {
  if (value === "none") return pickText(locale, TEXT.releaseNone);
  if (value === "pending") return pickText(locale, TEXT.releasePending);
  return value;
};

const isAbortSignalLike = (value: unknown): value is AbortSignalLike =>
  typeof value === "object"
  && value !== null
  && "aborted" in value
  && typeof value.aborted === "boolean"
  && "addEventListener" in value
  && typeof value.addEventListener === "function"
  && "removeEventListener" in value
  && typeof value.removeEventListener === "function";

const REQUEST_KEY = "demo:async-failure:0";
const SIMULATED_URL = "https://demo.basaltjs.invalid/upstream/status";
const SIMULATED_DELAY_MS = 180;

const requestIdentity: RequestIdentity = Object.freeze({
  kind: "demo",
  provenance: "async-failure",
  revision: 0n,
});

const requestConfig: BrowserRequest = Object.freeze({
  tag: "Fetch",
  url: SIMULATED_URL,
});

const requestFootprint: RequestFootprint = Object.freeze({
  reads: [],
  writes: [],
  effectClass: "OrderedEffect",
});

export const asyncFailureDemo: DemoDefinition = {
  id: "async-failure",
  index: "08",
  group: "DOM & Adapters",
  title: {
    en: "Async request failure",
    ja: "非同期リクエストの失敗",
  },
  description: {
    en: "A simulated in-page fetch executes through FetchHttpAdapter and the necoherence networkEffect state machine, surfacing failures and cancellations as typed values.",
    ja: "ページ内で完結する疑似 fetch を FetchHttpAdapter と necoherence の networkEffect ステートマシン経由で実行します。失敗もキャンセルも、型付きの値としてそのまま受け取れます。",
  },
  primitives: ["createBrowserRequestAdapter", "FetchHttpAdapter"],
  mount(content, context) {
    const t = (text: LocalizedText): string => pickText(readLocale(context), text);
    const [phase, setPhase] = createSignal("Idle");
    const [outcomeTag, setOutcomeTag] = createSignal("Progress");
    const [detail, setDetail] = createSignal<DetailState>({ kind: "none" });
    const [releaseKind, setReleaseKind] = createSignal("none");
    const activeTimers = new Set<ReturnType<typeof setTimeout>>();
    let activeHandle: ExecutionHandle | undefined;
    let disposed = false;

    const applySignal = (signal: AdapterSignal<void>): void => {
      switch (signal.tag) {
        case "started":
          activeHandle = signal.handle;
          setPhase("Issued");
          setOutcomeTag("Progress");
          setDetail({ kind: "awaiting" });
          return;
        case "completed":
          activeHandle = undefined;
          setPhase("Applied");
          setOutcomeTag("Applied");
          setDetail({ kind: "completed" });
          return;
        case "cancelledAtAdapter":
          activeHandle = undefined;
          setPhase("cancelledAtAdapter");
          setOutcomeTag("Applied");
          setDetail({ kind: "cancelled", handleValue: String(signal.handle.value) });
          return;
        default: {
          const exhaustive: never = signal;
          throw new Error(`Unexpected adapter signal: ${String(exhaustive)}`);
        }
      }
    };

    const simulatedFetch: BrowserHttpFetchLike = (_target, options) =>
      new Promise((_resolve, reject) => {
        const abortSignal = isAbortSignalLike(options.signal) ? options.signal : undefined;
        if (abortSignal?.aborted) {
          reject(new DOMException("Request aborted", "AbortError"));
          return;
        }
        const onAbort = (): void => {
          clearTimeout(timer);
          if (activeTimers.delete(timer)) {
            reject(new DOMException("Request aborted", "AbortError"));
          }
        };
        const timer = setTimeout(() => {
          abortSignal?.removeEventListener("abort", onAbort);
          if (activeTimers.delete(timer)) {
            reject(new TypeError("Simulated network failure: upstream unreachable"));
          }
        }, SIMULATED_DELAY_MS);
        activeTimers.add(timer);
        abortSignal?.addEventListener("abort", onAbort, { once: true });
      });

    const adapter = createBrowserRequestAdapter(
      new Map([[REQUEST_KEY, requestConfig]]),
      {
        createHttpAdapter: adapterOptions => {
          const inner = new FetchHttpAdapter({ ...adapterOptions, fetch: simulatedFetch });
          return {
            start: command => inner.start(command),
            observe: attempt => inner.observe(attempt),
            cancel: command => inner.cancel(command),
            release: (state, attempt) => {
              const decision = inner.release(state, attempt);
              if (!disposed) setReleaseKind(decision.kind);
              return decision;
            },
          };
        },
      },
    );

    const stopInFlight = (onCancelFailure?: () => void): void => {
      if (activeHandle !== undefined) {
        const handle = activeHandle;
        activeHandle = undefined;
        const cancelled = adapter.cancel(Object.freeze({
          tag: "cancelCommand",
          identity: requestIdentity,
          handle,
        }));
        if (cancelled.tag === "adapterFailed") {
          onCancelFailure?.();
        }
      }
      for (const timer of activeTimers) clearTimeout(timer);
      activeTimers.clear();
    };

    onCleanup(() => {
      disposed = true;
      stopInFlight();
    });

    const runRequest = (): void => {
      if (disposed || activeHandle !== undefined) return;
      batch(() => {
        setPhase("Issued");
        setOutcomeTag("Progress");
        setDetail({ kind: "awaiting" });
        setReleaseKind("pending");
      });
      const issued = adapter.issue(
        Object.freeze({
          tag: "startCommand",
          identity: requestIdentity,
          footprint: requestFootprint,
        }),
        observed => {
          if (disposed) return;
          batch(() => {
            if (observed.tag === "adapterFailed") {
              activeHandle = undefined;
              setPhase("BoundaryFailed");
              setOutcomeTag("BoundaryFailed");
              setDetail({ kind: "failed", tag: observed.failure.tag, detail: observed.failure.detail });
            } else {
              applySignal(observed.signal);
            }
          });
        },
      );
      batch(() => {
        if (issued.tag === "appliedSignal") {
          applySignal(issued.signal);
        } else {
          activeHandle = undefined;
          setPhase("BoundaryFailed");
          setOutcomeTag("BoundaryFailed");
          setDetail({ kind: "failed", tag: issued.failure.tag, detail: issued.failure.detail });
        }
      });
    };

    const cancelRequest = (): void => {
      if (disposed || activeHandle === undefined) return;
      const handle = activeHandle;
      activeHandle = undefined;
      const cancelled = adapter.cancel(Object.freeze({
        tag: "cancelCommand",
        identity: requestIdentity,
        handle,
      }));
      batch(() => {
        if (cancelled.tag === "appliedSignal") {
          applySignal(cancelled.signal);
        } else {
          setPhase("BoundaryFailed");
          setOutcomeTag("BoundaryFailed");
          setDetail({ kind: "failed", tag: cancelled.failure.tag, detail: cancelled.failure.detail });
        }
      });
    };

    const reset = (): void => {
      let nextDetail: DetailState = { kind: "none" };
      stopInFlight(() => {
        nextDetail = { kind: "resetAfterSettlement" };
      });
      batch(() => {
        setPhase("Idle");
        setOutcomeTag("Progress");
        setDetail(nextDetail);
        setReleaseKind("none");
      });
    };

    const actions = {
      runRequest,
      cancelRequest,
      reset,
    };

    attachDemoView(
      content,
      <div class="demo-work">
        <div class="demo-actions">
          <button type="button" data-action="run" bool:disabled={phase() === "Issued"} onClick={actions.runRequest}>{t(TEXT.run)}</button>
          <button type="button" data-action="cancel" bool:disabled={phase() !== "Issued"} onClick={actions.cancelRequest}>{t(TEXT.cancel)}</button>
          <button type="button" class="action-quiet" data-action="reset" onClick={actions.reset}>{t(TEXT.reset)}</button>
        </div>
        <dl class="state-list">
          <div class="state-row">
            <dt>{t(TEXT.state)}</dt>
            <dd data-field="phase" data-state={phase()} data-outcome={outcomeTag()}>{phase()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.detail)}</dt>
            <dd data-field="detail" data-state={detail().kind} data-outcome={outcomeTag()}>{formatDetail(readLocale(context), detail())}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.hostRecord)}</dt>
            <dd data-field="release" data-state={releaseKind()}>{formatRelease(readLocale(context), releaseKind())}</dd>
          </div>
        </dl>
      </div>,
    );

    return { reset };
  },
};

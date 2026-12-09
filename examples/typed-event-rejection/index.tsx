import { disposeBrowserEventRoot, isBrowserEventDomainRejected, listenBrowserEvent, rejectBrowserEvent, type BrowserEventDomainRejected } from "@barineco/basalt-dom";
import { batch, createSignal, createStoreSignal, getOwner, onCleanup, type ResourceId, type Store } from "@barineco/basalt-reactive";
import { observe, snapshotStore } from "necoherence";
import { pickText, type LocalizedText } from "../i18n.ts";
import { attachDemoView, readLocale, type DemoDefinition } from "../shared.ts";

interface QuotaState {
  readonly quota: bigint;
}

type QuotaRejection = "below-minimum" | "above-maximum";
type QuotaDelta = -1n | 1n;

const MIN_QUOTA = 0n;
const MAX_QUOTA = 5n;
const INITIAL_QUOTA = 2n;
const EVENT_NAME = "quota-step";
const quotaResource: ResourceId = { kind: "quota", name: "value" };
const basisResource: ResourceId = { kind: "quota", name: "basis" };

const TEXT: {
  readonly reset: LocalizedText;
  readonly quota: LocalizedText;
  readonly revision: LocalizedText;
  readonly outcome: LocalizedText;
  readonly rejection: LocalizedText;
  readonly none: LocalizedText;
} = {
  reset: { en: "Reset", ja: "リセット" },
  quota: { en: "quota (0..5)", ja: "値 ( 0..5 )" },
  revision: { en: "revision", ja: "リビジョン" },
  outcome: { en: "outcome", ja: "結果" },
  rejection: { en: "rejection", ja: "拒否理由" },
  none: { en: "none", ja: "なし" },
};

const createInitialStore = (): Store<QuotaState> => {
  const admission = snapshotStore<QuotaState>([
    [quotaResource, { value: 0n }, { quota: INITIAL_QUOTA }],
    [basisResource, { value: 0n }, { quota: INITIAL_QUOTA }],
  ]);
  if (admission.tag !== "Accepted") {
    throw new Error(`Quota store admission failed: ${admission.tag}`);
  }
  return admission.value;
};

const readQuota = (value: Store<QuotaState>): { readonly quota: bigint; readonly revision: bigint } => {
  const observed = observe(value, quotaResource);
  if (observed.tag !== "Found") {
    throw new Error("Quota resource is missing");
  }
  return { quota: observed.payload.quota, revision: observed.revision.value };
};

const reduceQuota = (current: QuotaState, delta: QuotaDelta): QuotaState | BrowserEventDomainRejected<QuotaRejection> => {
  const next = current.quota + delta;
  if (next < MIN_QUOTA) return rejectBrowserEvent("below-minimum");
  if (next > MAX_QUOTA) return rejectBrowserEvent("above-maximum");
  return { quota: next };
};

export const typedEventRejectionDemo: DemoDefinition = {
  id: "typed-event-rejection",
  index: "07",
  group: "DOM & Adapters",
  title: {
    en: "Typed event rejection",
    ja: "型付きのイベント拒否",
  },
  description: {
    en: "Quota events outside 0..5 return typed domain rejections from listenBrowserEvent without advancing the versioned Store revision.",
    ja: "0..5 の範囲を超える操作は、listenBrowserEvent から型付きの拒否結果として返ります。拒否されたとき、Store のリビジョンは進みません。",
  },
  primitives: ["listenBrowserEvent", "rejectBrowserEvent", "isBrowserEventDomainRejected"],
  mount(content, context) {
    const t = (text: LocalizedText): string => pickText(readLocale(context), text);
    const owner = getOwner();
    if (!owner) throw new Error("Typed event rejection demo requires an active owner");

    const store = createStoreSignal(createInitialStore());
    const [quota, setQuota] = createSignal(String(INITIAL_QUOTA));
    const [revision, setRevision] = createSignal("0");
    const [outcome, setOutcome] = createSignal("Applied");
    const [reason, setReason] = createSignal("none");
    let eventHost: HTMLDivElement | undefined;

    const dispatchStep = (delta: QuotaDelta): void => {
      if (!eventHost) return;
      const view = eventHost.ownerDocument.defaultView;
      const CustomEventConstructor = view?.CustomEvent ?? CustomEvent;
      const delivered = eventHost.dispatchEvent(new CustomEventConstructor<QuotaDelta>(EVENT_NAME, { detail: delta }));
      if (!delivered) {
        throw new Error("Quota step event was unexpectedly cancelled");
      }
    };

    const reset = (): void => {
      batch(() => {
        store[1](createInitialStore());
        setOutcome("Applied");
        setReason("none");
      });
    };

    const actions = {
      decrement: (): void => dispatchStep(-1n),
      increment: (): void => dispatchStep(1n),
      reset,
    };

    attachDemoView(
      content,
      <div class="demo-work" ref={element => { eventHost = element; }}>
        <div class="demo-actions">
          <button type="button" data-action="decrement" onClick={actions.decrement}>-1</button>
          <button type="button" data-action="increment" onClick={actions.increment}>+1</button>
          <button type="button" class="action-quiet" data-action="reset" onClick={actions.reset}>{t(TEXT.reset)}</button>
        </div>
        <dl class="state-list">
          <div class="state-row">
            <dt>{t(TEXT.quota)}</dt>
            <dd data-field="quota">{quota()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.revision)}</dt>
            <dd data-field="revision">{revision()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.outcome)}</dt>
            <dd data-field="outcome" data-outcome={outcome()}>{outcome()}</dd>
          </div>
          <div class="state-row">
            <dt>{t(TEXT.rejection)}</dt>
            <dd
              data-field="reason"
              data-state={reason()}
              data-outcome={outcome() === "Rejected" ? "Rejected" : undefined}
              classList={{ "is-muted": outcome() !== "Rejected" }}
            >
              {reason() === "none" ? t(TEXT.none) : reason()}
            </dd>
          </div>
        </dl>
      </div>,
    );

    if (!eventHost) throw new Error("Quota event host failed to mount");

    const listener = listenBrowserEvent<QuotaState, CustomEvent<QuotaDelta>, QuotaRejection>({
      resource: quotaResource,
      readSetResources: [quotaResource, basisResource],
      owner,
      target: eventHost,
      eventName: EVENT_NAME,
      store,
      nextState: event => reduceQuota({ quota: readQuota(store[0]()).quota }, event.detail),
      project: nextStore => {
        const snapshot = readQuota(nextStore);
        setQuota(String(snapshot.quota));
        setRevision(String(snapshot.revision));
      },
      receiveOutcome: result => {
        setOutcome(result.tag);
        setReason(result.tag === "Rejected" && isBrowserEventDomainRejected(result.reason) ? String(result.reason.reason) : "none");
      },
    });
    if (listener.tag !== "Applied") {
      throw new Error(`Failed to attach quota listener: ${listener.tag}`);
    }

    onCleanup(() => {
      const disposed = disposeBrowserEventRoot(owner);
      if (disposed.tag === "BoundaryFailed") {
        throw new Error(`Failed to dispose quota listener: ${disposed.failure.tag}`);
      }
      if (disposed.tag !== "Applied") {
        throw new Error(`Failed to dispose quota listener: ${disposed.tag}`);
      }
    });

    return { reset };
  },
};

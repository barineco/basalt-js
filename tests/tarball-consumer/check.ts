import { compile } from "@barineco/basalt-compiler";
import {
  createBrowser,
  createBrowserRequestAdapter,
  createDomResourceId,
  isBrowserEventDomainRejected,
  mountDomProjection,
  projectDomCommand,
  rejectBrowserEvent,
  setBoolAttribute,
  setStyleProperty,
  style,
  template,
  type Browser,
  type BrowserEventDomainRejected,
  type BrowserEventOutcome,
  type BrowserHttpAdapter,
  type BrowserRequest,
  type BrowserRequestAdapter,
  type BrowserRequestAdapterOptions,
  type DomCommand,
  type DomResult,
} from "@barineco/basalt-dom";
import {
  batch,
  createContext,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  createStoreSignal,
  getOwner,
  onCleanup,
  provideContext,
  untrack,
  useContext,
  type ComputationPlaces,
  type Context,
  type Owner,
  type StoreSignal,
} from "@barineco/basalt-reactive";

const result = compile("const v = () => <div/>;", { filename: "check.tsx" });
const code: string = result.code;
void code;

createRoot(() => {
  const [value, setValue] = createSignal(0);
  const doubled = createMemo(() => value() * 2);
  const peeked: number = untrack(() => doubled());
  void peeked;
  createEffect(() => { doubled(); });
  batch(() => setValue(1));
  const owner: Owner | undefined = getOwner();
  onCleanup(() => {});
  const context: Context<number> = createContext(0);
  provideContext(context, 1);
  const inherited: number = useContext(context);
  void owner;
  void inherited;
});

const places: ComputationPlaces = { readPlaces: new Set(["a"]), writePlaces: new Set(["b"]) };
void places;
const store: StoreSignal<{ readonly n: number }> = createStoreSignal({ n: 0 });
void store;

const clone: () => Element = template("<div/>");
void clone;

const resource = createDomResourceId("check-node");
const command: DomCommand = { tag: "SetText", resource, value: "x" };
const projected: DomCommand = projectDomCommand(command);
void projected;

const browser: Browser = createBrowser(new Map(), new Map());
const applied: DomResult<void> = browser.apply(command);
void applied;

const outcome: BrowserEventOutcome<number> | undefined = undefined;
void outcome;
const domainOutcome: BrowserEventOutcome<number, Event, string> | undefined = undefined;
const domainRejected: BrowserEventDomainRejected<string> = rejectBrowserEvent("invalid");
const narrowedReason: string | undefined = isBrowserEventDomainRejected(domainRejected) ? domainRejected.reason : undefined;
void domainOutcome;
void narrowedReason;

const adapterOptions: BrowserRequestAdapterOptions = {};
const httpAdapterRef: BrowserHttpAdapter | undefined = undefined;
const requestAdapter: BrowserRequestAdapter = createBrowserRequestAdapter(
  new Map<string, BrowserRequest>(),
  adapterOptions,
);
void httpAdapterRef;
void requestAdapter;
const setStyleRef: (node: HTMLElement | SVGElement, name: string, value: unknown) => void = setStyleProperty;
const setBoolRef: (node: Element, name: string, value: unknown) => void = setBoolAttribute;
const styleRef: (
  node: HTMLElement | SVGElement,
  value: string | Record<string, string | null> | null,
  previous?: string | Record<string, string | null>,
) => string | Record<string, string | null> | null = style;
void setStyleRef;
void setBoolRef;
void styleRef;
void mountDomProjection;

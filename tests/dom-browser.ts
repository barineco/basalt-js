import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  acquireReadSet,
  createEffect,
  createRoot,
  createSignal,
  createStoreSignal,
  drainEvaluationDiagnostics,
  drainLifecycleDiagnostics,
  empty,
  getOwner,
  onCleanup,
  startReactiveRequest,
  submitReactiveRequest,
  type AsyncRequest,
  type AsyncRequestAdapter,
  type Owner,
  type ReadSetAcquisition,
  type ReadSetAdoptionRejected,
  type ReadSetResourcePair,
  type RequestIdentity,
} from "@barineco/basalt-reactive";
import * as domExports from "@barineco/basalt-dom";
import {
  addEventListener,
  classList,
  className,
  createBrowser,
  createComponent,
  createDomResourceId,
  delegateEvents,
  disposeBrowserEventRoot,
  dynamicProperty,
  effect,
  insert,
  isBrowserEventDomainRejected,
  listenBrowserEvent,
  memo,
  mergeProps,
  mountDomProjection,
  projectDomCommand,
  rejectBrowserEvent,
  setAttribute,
  setAttributeNS,
  setBoolAttribute,
  setStyleProperty,
  spread,
  style,
  template,
  use,
  DomProjectionError,
  type BrowserEventDomainRejected,
  type BrowserEventInput,
  type BrowserEventOutcome,
  type BrowserEventRejected,
  type DomCommand,
  type DomProjection,
  type DomResourceId,
} from "@barineco/basalt-dom";
import { BasaltCompileError, compile } from "@barineco/basalt-compiler";
import { observe, snapshotStore, type CostSelection, type MeaningPermission, type RequestInput, type ResourceBudget, type Store } from "necoherence";

const dom = new JSDOM("");
const window = dom.window;
(globalThis as Record<string, unknown>).document = window.document;
(globalThis as Record<string, unknown>).Node = window.Node;
(globalThis as Record<string, unknown>).Element = window.Element;
(globalThis as Record<string, unknown>).HTMLElement = window.HTMLElement;
(globalThis as Record<string, unknown>).Event = window.Event;
(globalThis as Record<string, unknown>).SVGElement = window.SVGElement;

const document = window.document;
let passed = 0;
const ok = (name: string): void => { passed += 1; console.log(`ok ${passed} - ${name}`); };

{
  const source = `
export const View = (p) => (
  <div class={p.cls()} id={p.id} style={{ color: "red" }} onClick={p.onClick}>
    <span>{p.label()}</span>
    <button on:save={p.onSave} {...p.extra} />
  </div>
);`;
  const compiled = compile(source).code;
  const helpers: Record<string, unknown> = { template, insert, effect, memo, createComponent, use, addEventListener, delegateEvents, setAttribute, setAttributeNS, className, classList, style, spread, mergeProps, dynamicProperty };
  const emitted = [...compiled.matchAll(/_?\$?(\w+) as _\$(\w+)/g)].map(m => m[2]);
  for (const name of emitted) assert.ok(helpers[name], `compiler emitted helper is missing: ${name}`);
  const importNames = [...compiled.matchAll(/import \{ (\w+) as _\$(\w+) \}/g)].map(m => m[2]);
  for (const name of importNames) assert.ok(helpers[name], `compiler emitted helper is missing: ${name}`);
  const body = compiled.replace(/import[^\n]+\n/g, "").replace(/export /g, "") + "; return { View };";
  const factory = new Function(...importNames.map(name => `_$${name}`), body);
  const { View } = factory(...importNames.map(name => helpers[name]));

  const [label, setLabel] = createSignal("hello");
  const [cls, setCls] = createSignal("first");
  const events: string[] = [];
  const root = document.createElement("section");
  document.body.appendChild(root);
  let saved = false;
  createRoot(() => {
    mountDomProjection({ document });
    const view = View({ cls, id: "outer", label, onClick: () => events.push("delegated"), onSave: () => { saved = true; }, extra: { title: "tip", "data-x": "1" } });
    root.appendChild(view as Node);
  });
  const div = root.querySelector("div")!;
  assert.equal(div.getAttribute("class"), "first");
  assert.equal(div.getAttribute("id"), "outer");
  assert.equal(div.style.color, "red");
  assert.equal(root.querySelector("span")!.textContent, "hello");
  const button = root.querySelector("button")!;
  assert.equal(button.getAttribute("title"), "tip");
  assert.equal(button.getAttribute("data-x"), "1");
  div.dispatchEvent(new window.Event("click", { bubbles: true }));
  assert.deepEqual(events, ["delegated"]);
  button.dispatchEvent(new window.Event("save"));
  assert.ok(saved);
  setLabel("world");
  assert.equal(root.querySelector("span")!.textContent, "world");
  setCls("second");
  assert.equal(div.getAttribute("class"), "second");
  ok("compiler emitted surface maps one-to-one to managed entries");
}

{
  const resources = new Map<DomResourceId, Node>();
  const parent = document.createElement("div");
  resources.set("parent", parent);
  const detached = document.createElement("i");
  resources.set("detached", detached);
  const browser = createBrowser(resources, new Map());
  const result = browser.applySequence([
    { tag: "SetText", resource: "parent", value: "applied" },
    { tag: "RemoveNode", resource: "detached" },
    { tag: "SetText", resource: "parent", value: "unapplied" },
  ]);
  assert.equal(result.applied.length, 1);
  assert.equal(result.applied[0].command.tag, "SetText");
  assert.equal(result.unapplied.length, 1);
  assert.equal(result.unapplied[0].tag, "SetText");
  assert.equal(result.failure?.tag, "DomNodeExternallyRemoved");
  assert.equal(parent.textContent, "applied", "applied command persists and unapplied commands are not executed");
  ok("partial application preserves applied and unapplied commands");
}

{
  const projection = createRoot(() => mountDomProjection({ document }));
  const host = document.createElement("div");
  document.body.appendChild(host);
  const placed = document.createElement("b");
  host.appendChild(placed);
  const parentId = ((): DomResourceId => {
    const p = projection as DomProjection;
    const id = createDomResourceId("host");
    p.nodes.set(id, host);
    p.nodeIds.set(host, id);
    return id;
  })();
  const nodeId = createDomResourceId("placed");
  projection.nodes.set(nodeId, placed);
  projection.nodeIds.set(placed, nodeId);
  placed.remove();
  const external = projection.browser.applySequence([{ tag: "RemoveNode", resource: nodeId }]);
  assert.equal(external.failure?.tag, "DomNodeExternallyRemoved");

  const domB = new JSDOM("");
  const docB = domB.window.document;
  const rootA = document.createElement("div");
  const rootB = docB.createElement("div");
  createRoot(() => {
    mountDomProjection({ document });
    insert(rootA, "in-a");
  });
  createRoot(() => {
    mountDomProjection({ document: docB });
    insert(rootB, "in-b");
  });
  assert.equal(rootA.textContent, "in-a");
  assert.equal(rootA.childNodes[0].ownerDocument, document);
  assert.equal(rootB.textContent, "in-b");
  assert.equal(rootB.childNodes[0].ownerDocument, docB);
  assert.notEqual(rootA.childNodes[0].ownerDocument, rootB.childNodes[0].ownerDocument);

  const resource = Object.freeze({ kind: "test", name: "root-recreation" });
  const resourceB = Object.freeze({ kind: "test", name: "root-recreation-basis" });
  const readSetResources: ReadSetResourcePair = [resource, resourceB];
  const admission = snapshotStore<bigint>([[resource, { value: 0n }, 0n], [resourceB, { value: 0n }, 0n]]);
  if (admission.tag !== "Accepted") throw new Error("fixture store must be admitted");
  const store = createStoreSignal(admission.value);
  const acquisitionResult = acquireReadSet<bigint>(store[0](), readSetResources);
  if (acquisitionResult.tag !== "Applied") throw new Error("fixture read set must be acquired");
  const acquisition: ReadSetAcquisition<bigint> = acquisitionResult.value;
  const target = document.createElement("div");
  let firstDispose: (() => void) | undefined;
  let firstOwner: Owner | undefined;
  const eventInput = (owner: Owner): BrowserEventInput<bigint, Event> => ({
    resource,
    readSetResources,
    owner,
    target,
    eventName: "hit",
    store,
    nextState: () => 1n,
    project: () => undefined,
    receiveOutcome: () => undefined,
  });
  createRoot(rootDispose => {
    firstDispose = rootDispose;
    const currentOwner = getOwner();
    assert.ok(currentOwner);
    firstOwner = currentOwner;
    const initial = listenBrowserEvent(eventInput(currentOwner));
    assert.equal(initial.tag, "Applied");
  });
  target.dispatchEvent(new window.Event("hit"));
  assert.ok(firstDispose);
  assert.ok(firstOwner);
  firstDispose();
  assert.equal(disposeBrowserEventRoot(firstOwner).tag, "Applied", "root disposal closes idempotently");
  createRoot(() => {
    const secondOwner = getOwner();
    assert.ok(secondOwner);
    assert.notEqual(secondOwner, firstOwner);
    const second = listenBrowserEvent(eventInput(secondOwner));
    assert.equal(second.tag, "Applied", "recreating a listener after owner disposal succeeds under a new root");
  });
  ok("external removal, multiple documents, and root recreation");
}

{
  const resource = Object.freeze({ kind: "test", name: "event-snapshot" });
  const resourceB = Object.freeze({ kind: "test", name: "event-snapshot-basis" });
  const readSetResources: ReadSetResourcePair = [resource, resourceB];
  const admission = snapshotStore<bigint>([[resource, { value: 0n }, 0n], [resourceB, { value: 0n }, 0n]]);
  if (admission.tag !== "Accepted") throw new Error("fixture store must be admitted");
  const store = createStoreSignal(admission.value);
  const acquisitionResult = acquireReadSet<bigint>(store[0](), readSetResources);
  if (acquisitionResult.tag !== "Applied") throw new Error("fixture read set must be acquired");
  const target = document.createElement("div");
  const outcomes: { tag: string; snapshot?: unknown; hasEvent?: boolean; state?: bigint }[] = [];
  createRoot(() => {
    const initial = listenBrowserEvent({
      resource,
      readSetResources,
      owner: getOwner(),
      target,
      eventName: "mutate",
      store,
      nextState: (event: Event) => BigInt((event as unknown as { detail?: string }).detail === "captured-at-dispatch" ? 1 : 0),
      project: () => undefined,
      receiveOutcome: outcome => {
        if (outcome.tag === "Applied") outcomes.push({ tag: outcome.tag, snapshot: outcome.value.eventSnapshot, hasEvent: "event" in outcome.value, state: outcome.value.payload });
      },
    });
    assert.equal(initial.tag, "Applied");
  });
  const event = new window.Event("mutate");
  (event as unknown as { detail: string }).detail = "captured-at-dispatch";
  target.dispatchEvent(event);
  (event as unknown as { detail: string }).detail = "mutated-after";
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].state, 0n, "outcome payload holds the pre-dispatch observed value");
  const stored = observe(store[0](), resource);
  assert.equal(stored.tag, "Found");
  if (stored.tag === "Found") {
    assert.equal(stored.revision.value, 1n);
    assert.equal(stored.payload, 1n, "store adopts the value computed from the event at dispatch");
  }
  assert.equal(outcomes[0].hasEvent, false, "outcome does not retain a raw Event reference");
  const snapshot = outcomes[0].snapshot as { type: string; timeStamp: number };
  assert.equal(snapshot.type, "mutate");
  assert.equal(typeof snapshot.timeStamp, "number");
  ok("event ingestion captures an immutable snapshot at dispatch");
}

{
  const host = document.createElement("div");
  document.body.appendChild(host);
  const directCalls: string[] = [];
  const delegatedCalls: string[] = [];
  let rootDispose: () => void;
  const el = document.createElement("button");
  host.appendChild(el);
  createRoot(dispose => {
    rootDispose = dispose;
    mountDomProjection({ document });
    addEventListener(el, "ping", () => directCalls.push("direct"));
    addEventListener(el, "click", () => delegatedCalls.push("delegated"), true);
    insert(host, document.createElement("i"));
  });
  el.dispatchEvent(new window.Event("ping"));
  el.dispatchEvent(new window.Event("click", { bubbles: true }));
  assert.deepEqual(directCalls, ["direct"]);
  assert.deepEqual(delegatedCalls, ["delegated"]);
  const insertedBefore = host.querySelectorAll("i").length;
  assert.equal(insertedBefore, 1);

  const resource = Object.freeze({ kind: "test", name: "owner-cleanup-request" });
  const resourceB = Object.freeze({ kind: "test", name: "owner-cleanup-request-basis" });
  const readSetResources: ReadSetResourcePair = [resource, resourceB];
  const admission = snapshotStore<bigint>([[resource, { value: 0n }, 0n], [resourceB, { value: 0n }, 0n]]);
  if (admission.tag !== "Accepted") throw new Error("fixture store must be admitted");
  const store = createStoreSignal(admission.value);
  const acquisitionResult = acquireReadSet<bigint>(store[0](), readSetResources);
  if (acquisitionResult.tag !== "Applied") throw new Error("fixture read set must be acquired");
  const budget: ResourceBudget = Object.freeze({ pendingMaximum: { resource: "pending", maximum: 10n }, inFlightMaximum: { resource: "in-flight", maximum: 10n }, concurrentMaximum: { resource: "concurrent", maximum: 10n } });
  const identity: RequestIdentity = Object.freeze({ kind: "test", provenance: "owner-cleanup-request", revision: 1n });
  const permission: MeaningPermission = Object.freeze({ tag: "permitted", identity, evidence: [] });
  const requestInput: RequestInput = Object.freeze({ identity, footprint: { reads: [], writes: ["test:owner-cleanup-request"], effectClass: "Pure" as const }, demand: { pending: 1n, inFlight: 1n, concurrent: 1n }, permission });
  const selection: CostSelection = Object.freeze({ tag: "executeNow", identity, evidence: { identifier: "t", digest: "t", artifactPath: "t" }, cost: 0n });
  const cancelled: string[] = [];
  const adapter: AsyncRequestAdapter<bigint> = {
    issue(command) {
      return Object.freeze({ tag: "appliedSignal" as const, signal: { tag: "started" as const, identity: command.identity, handle: { value: "handle-owner-cleanup-request" } } });
    },
    cancel(command) {
      cancelled.push(command.handle.value);
      return Object.freeze({ tag: "appliedSignal" as const, signal: { tag: "cancelledAtAdapter" as const, identity: command.identity, handle: command.handle } });
    },
  };
  const found = observe(store[0](), resource);
  if (found.tag !== "Found") throw new Error("fixture store must contain its resource");
  const request: AsyncRequest<bigint, bigint> = {
    lifecycle: createSignal(empty("LatestWins", budget)),
    store,
    observation: { payload: found.payload, basis: { resource, revision: found.revision }, observedAt: 0n },
    readSetResources,
    readSetAcquisition: acquisitionResult.value,
    mapCompletion: () => { throw new Error("cancelled request must not map"); },
    adapter,
  };
  createRoot(dispose => {
    const submitted = submitReactiveRequest(request, requestInput);
    if (submitted.tag !== "accepted") throw new Error("submission must be accepted");
    const started = startReactiveRequest(request, { accepted: submitted.accepted, selection });
    assert.equal(started.tag, "publishing");
    dispose();
  });
  assert.deepEqual(cancelled, ["handle-owner-cleanup-request"], "owner disposal cancels in-flight request via adapter.cancel");

  rootDispose!();
  el.dispatchEvent(new window.Event("ping"));
  el.dispatchEvent(new window.Event("click", { bubbles: true }));
  assert.deepEqual(directCalls, ["direct"], "direct listener does not fire after owner disposal");
  assert.deepEqual(delegatedCalls, ["delegated"], "delegated handler is released after owner disposal");
  assert.equal((el as unknown as Record<string, unknown>)["$$click"], undefined, "delegated $$click property is cleared");
  assert.equal(host.querySelectorAll("i").length, 0, "projected node is released on owner disposal");
  ok("disposing an owner releases listeners, in-flight request, and projected nodes");
}

{
  const exhaustiveDefaultRejected = (reason: BrowserEventRejected<bigint>): string => {
    if (reason.tag === "UnknownResource") return reason.tag;
    const adoptionRejected: ReadSetAdoptionRejected<bigint> = reason;
    return adoptionRejected.tag;
  };
  assert.equal(typeof exhaustiveDefaultRejected, "function");
  type UnbrandedNotAssignable = { readonly tag: "BrowserEventDomainRejected"; readonly reason: string } extends BrowserEventDomainRejected<string> ? never : true;
  const unbrandedNotAssignable: UnbrandedNotAssignable = true;
  assert.equal(unbrandedNotAssignable, true);

  const resource = Object.freeze({ kind: "test", name: "domain-rejection" });
  const resourceB = Object.freeze({ kind: "test", name: "domain-rejection-basis" });
  const readSetResources: ReadSetResourcePair = [resource, resourceB];
  const admission = snapshotStore<bigint>([[resource, { value: 0n }, 10n], [resourceB, { value: 0n }, 0n]]);
  if (admission.tag !== "Accepted") throw new Error("fixture store must be admitted");
  const store = createStoreSignal(admission.value);
  const target = document.createElement("div");
  const outcomes: BrowserEventOutcome<bigint, Event, string>[] = [];
  let projectCalls = 0;
  let rootDispose: (() => void) | undefined;
  createRoot(dispose => {
    rootDispose = dispose;
    const initial = listenBrowserEvent<bigint, Event, string>({
      resource,
      readSetResources,
      owner: getOwner(),
      target,
      eventName: "validate",
      store,
      nextState: event => (event as unknown as { detail?: string }).detail === "bad" ? rejectBrowserEvent("invalid-input") : 20n,
      project: () => { projectCalls += 1; },
      receiveOutcome: outcome => { outcomes.push(outcome); },
    });
    assert.equal(initial.tag, "Applied");
  });
  const projectCallsBeforeReject = projectCalls;
  const beforeObserved = observe(store[0](), resource);
  if (beforeObserved.tag !== "Found") throw new Error("resource must exist");
  const badEvent = new window.Event("validate");
  (badEvent as unknown as { detail: string }).detail = "bad";
  target.dispatchEvent(badEvent);
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].tag, "Rejected");
  if (outcomes[0].tag === "Rejected") {
    assert.ok(isBrowserEventDomainRejected(outcomes[0].reason));
    assert.equal(outcomes[0].reason.tag, "BrowserEventDomainRejected");
    assert.equal(outcomes[0].reason.reason, "invalid-input");
    assert.equal(Object.isFrozen(outcomes[0]), true);
    assert.equal(Object.isFrozen(outcomes[0].reason), true);
  }
  const afterObserved = observe(store[0](), resource);
  if (afterObserved.tag !== "Found") throw new Error("resource must exist");
  assert.equal(afterObserved.revision.value, beforeObserved.revision.value);
  assert.equal(afterObserved.payload, 10n);
  assert.equal(projectCalls, projectCallsBeforeReject);

  const okEvent = new window.Event("validate");
  (okEvent as unknown as { detail: string }).detail = "ok";
  target.dispatchEvent(okEvent);
  assert.equal(outcomes.length, 2);
  assert.equal(outcomes[1].tag, "Applied");
  const appliedObserved = observe(store[0](), resource);
  if (appliedObserved.tag !== "Found") throw new Error("resource must exist");
  assert.equal(appliedObserved.revision.value, beforeObserved.revision.value + 1n);
  assert.equal(appliedObserved.payload, 20n);
  assert.ok(projectCalls > projectCallsBeforeReject);
  rootDispose!();

  type PlainState = { readonly tag: "BrowserEventDomainRejected"; readonly reason: string };
  const fakeResource = Object.freeze({ kind: "test", name: "domain-rejection-non-collision" });
  const fakeResourceB = Object.freeze({ kind: "test", name: "domain-rejection-non-collision-basis" });
  const fakeAdmission = snapshotStore<PlainState>([
    [fakeResource, { value: 0n }, { tag: "BrowserEventDomainRejected", reason: "initial" }],
    [fakeResourceB, { value: 0n }, { tag: "BrowserEventDomainRejected", reason: "basis" }],
  ]);
  if (fakeAdmission.tag !== "Accepted") throw new Error("fixture store must be admitted");
  const fakeStore = createStoreSignal(fakeAdmission.value);
  const fakeTarget = document.createElement("div");
  const fakeOutcomes: BrowserEventOutcome<PlainState, Event, string>[] = [];
  let fakeDispose: (() => void) | undefined;
  createRoot(dispose => {
    fakeDispose = dispose;
    const initial = listenBrowserEvent<PlainState, Event, string>({
      resource: fakeResource,
      readSetResources: [fakeResource, fakeResourceB],
      owner: getOwner(),
      target: fakeTarget,
      eventName: "plain",
      store: fakeStore,
      nextState: () => ({ tag: "BrowserEventDomainRejected", reason: "fake" }),
      project: () => undefined,
      receiveOutcome: outcome => { fakeOutcomes.push(outcome); },
    });
    assert.equal(initial.tag, "Applied");
  });
  fakeTarget.dispatchEvent(new window.Event("plain"));
  assert.equal(fakeOutcomes.length, 1);
  assert.equal(fakeOutcomes[0].tag, "Applied");
  const fakeObserved = observe(fakeStore[0](), fakeResource);
  if (fakeObserved.tag !== "Found") throw new Error("resource must exist");
  assert.equal(fakeObserved.payload.tag, "BrowserEventDomainRejected");
  assert.equal(fakeObserved.payload.reason, "fake");
  assert.equal(isBrowserEventDomainRejected(fakeObserved.payload), false);
  fakeDispose!();
  ok("BrowserEventDomainRejected satisfies branded rejection, non-collision, and default never exhaustiveness");
}

{
  const fn = (): number => 42;
  const cmd: DomCommand = { tag: "SetProperty", resource: "n1", name: "data", value: 9007199254740993n };
  const cloned = projectDomCommand(cmd);
  assert.equal(cloned.tag, "SetProperty");
  if (cloned.tag === "SetProperty") assert.equal(cloned.value, 9007199254740993n);
  assert.equal(Object.isFrozen(cloned), true);
  const fnCmd: DomCommand = { tag: "SetProperty", resource: "n1", name: "cb", value: fn };
  const fnCloned = projectDomCommand(fnCmd);
  if (fnCloned.tag === "SetProperty") assert.equal(fnCloned.value, fn);
  const undefCmd: DomCommand = { tag: "SetProperty", resource: "n1", name: "opt", value: undefined };
  const undefCloned = projectDomCommand(undefCmd);
  if (undefCloned.tag === "SetProperty") assert.equal(undefCloned.value, undefined);
  ok("projectDomCommand preserves bigint, function, and undefined");
}

{
  const resources = new Map<DomResourceId, Node>();
  const host = document.createElement("div");
  const detached = document.createElement("span");
  resources.set("host", host);
  resources.set("detached", detached);
  const browser = createBrowser(resources, new Map());
  const okCmd: DomCommand = { tag: "SetText", resource: "host", value: "before" };
  const failCmd: DomCommand = { tag: "RemoveNode", resource: "detached" };
  const trailingCmd: DomCommand = { tag: "SetText", resource: "host", value: "after" };
  const seq = browser.applySequence([okCmd, failCmd, trailingCmd]);
  assert.equal(seq.applied.length, 1);
  assert.deepEqual(seq.applied[0].command, okCmd);
  assert.equal(seq.unapplied.length, 1);
  assert.deepEqual(seq.unapplied[0], trailingCmd);
  assert.equal(host.textContent, "before");
  assert.ok(seq.failure);
  if (seq.failure && seq.failure.tag !== "DomProjectionUnavailable") {
    assert.deepEqual(seq.failure.failedCommand, failCmd);
    assert.ok(seq.failure.cause instanceof Error);
    const err = new DomProjectionError(seq.failure);
    assert.equal(err.cause, seq.failure.cause);
  }
  ok("applySequence and DomProjectionError preserve failedCommand and cause");
}

{
  const domC = new JSDOM("");
  const docC = domC.window.document;
  let addCount = 0;
  let removeCount = 0;
  const origAdd = docC.addEventListener.bind(docC);
  const origRemove = docC.removeEventListener.bind(docC);
  docC.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    if (type === "click") addCount += 1;
    return origAdd(type, listener, options);
  }) as typeof docC.addEventListener;
  docC.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
    if (type === "click") removeCount += 1;
    return origRemove(type, listener, options);
  }) as typeof docC.removeEventListener;

  const btn = docC.createElement("button");
  docC.body.appendChild(btn);
  const [handler, setHandler] = createSignal<(() => void) | null>(() => { clicks += 1; });
  let clicks = 0;
  createRoot(dispose => {
    mountDomProjection({ document: docC });
    spread(btn, {
      get onClick() {
        return handler();
      },
    });
    assert.equal(addCount, 1, "delegated listener must be acquired once, not twice");
    btn.dispatchEvent(new domC.window.Event("click", { bubbles: true }));
    assert.equal(clicks, 1);
    setHandler(null);
    assert.equal(removeCount, 1, "setting delegated handler to null must release refcount to 0");
    btn.dispatchEvent(new domC.window.Event("click", { bubbles: true }));
    assert.equal(clicks, 1);
    dispose();
  });
  assert.equal(removeCount, 1, "double release must not drive refcount negative");
  ok("delegated event refcount reaches 0 cleanly and null handler in spread is safe");
}

{
  assert.throws(
    () => compile("const broken = <div ;", { filename: "broken.tsx" }),
    error => error instanceof BasaltCompileError && error.filename === "broken.tsx" && error.cause instanceof Error,
  );
  ok("compile wraps Babel failures in BasaltCompileError with cause");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const domR = new JSDOM("");
  const docR = domR.window.document;
  const tbody = docR.createElement("tbody");
  docR.body.appendChild(tbody);
  const [tick, setTick] = createSignal(0);
  const fired: string[] = [];
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    projection = mountDomProjection({ document: docR });
    createEffect(() => {
      const generation = tick();
      const row = docR.createElement("tr");
      className(row, `row-${generation}`);
      setAttribute(row, "data-gen", String(generation));
      const cell = docR.createElement("td");
      className(cell, "cell");
      setAttribute(cell, "data-cell", String(generation));
      const btn = docR.createElement("button");
      className(btn, "action");
      setAttribute(btn, "data-action", String(generation));
      addEventListener(btn, "ping", () => { fired.push(`direct-${generation}`); });
      addEventListener(btn, "click", () => { fired.push(`delegated-${generation}`); }, true);
      cell.appendChild(btn);
      row.appendChild(cell);
      tbody.replaceChildren(row);
    });
  });
  const steadyNodes = projection.nodes.size;
  const steadyHandlers = projection.handlers.size;
  assert.equal(steadyNodes, 1, "only listener-retained button remains in projection.nodes");
  assert.equal(steadyHandlers, 2, "only active row direct and delegated handlers remain");
  for (let i = 1; i <= 100; i += 1) {
    setTick(i);
    assert.equal(projection.nodes.size, steadyNodes, `nodes.size must stay constant at iteration ${i}`);
    assert.equal(projection.handlers.size, steadyHandlers, `handlers.size must stay constant at iteration ${i}`);
  }
  const latestBtn = tbody.querySelector("button")!;
  latestBtn.dispatchEvent(new domR.window.Event("ping"));
  latestBtn.dispatchEvent(new domR.window.Event("click", { bubbles: true }));
  assert.deepEqual(fired, ["direct-100", "delegated-100"]);
  rootDispose();
  assert.equal(projection.nodes.size, 0, "all managed nodes release on root dispose");
  assert.equal(projection.handlers.size, 0, "all managed handlers release on root dispose");
  latestBtn.dispatchEvent(new domR.window.Event("ping"));
  latestBtn.dispatchEvent(new domR.window.Event("click", { bubbles: true }));
  assert.deepEqual(fired, ["direct-100", "delegated-100"]);
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("projection nodes and handlers stay bounded across 100 row rebuilds and drain to 0 on dispose");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const elA = document.createElement("span");
  const elB = document.createElement("span");
  const elC = document.createElement("span");
  const recorded: DomCommand[] = [];
  const [current, setCurrent] = createSignal<Node | null>(elA);
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    const baseNodes = new Map<DomResourceId, Node>();
    const baseHandlers = new Map<string, EventListener>();
    let innerBrowser = createBrowser(baseNodes, baseHandlers);
    const spyBrowser = {
      apply(command: DomCommand) {
        recorded.push(command);
        return innerBrowser.apply(command);
      },
      applySequence(commands: readonly DomCommand[]) {
        recorded.push(...commands);
        return innerBrowser.applySequence(commands);
      },
      cleanup(resource: DomResourceId) {
        innerBrowser.cleanup(resource);
      },
    };
    projection = mountDomProjection({ document, browser: spyBrowser });
    innerBrowser = createBrowser(projection.nodes, projection.handlers);
    insert(host, () => current());
  });
  assert.equal(host.firstChild, elA);
  const insertA = recorded.find((cmd): cmd is Extract<DomCommand, { readonly tag: "InsertNode" }> => cmd.tag === "InsertNode");
  assert.ok(insertA);
  assert.equal(projection.nodes.size, 2);
  recorded.length = 0;
  setCurrent(elB);
  assert.equal(host.firstChild, elB);
  const removeA = recorded.find((cmd): cmd is Extract<DomCommand, { readonly tag: "RemoveNode" }> => cmd.tag === "RemoveNode");
  const insertB = recorded.find((cmd): cmd is Extract<DomCommand, { readonly tag: "InsertNode" }> => cmd.tag === "InsertNode");
  assert.ok(removeA && insertB);
  assert.equal(removeA.resource, insertA.node, "RemoveNode must use the same DomResourceId as InsertNode");
  assert.equal(projection.nodeIds.has(elA), false, "removed node must be released immediately after replacement");
  assert.equal(projection.nodes.size, 2);
  recorded.length = 0;
  setCurrent(elC);
  assert.equal(host.firstChild, elC);
  const removeB = recorded.find((cmd): cmd is Extract<DomCommand, { readonly tag: "RemoveNode" }> => cmd.tag === "RemoveNode");
  const insertC = recorded.find((cmd): cmd is Extract<DomCommand, { readonly tag: "InsertNode" }> => cmd.tag === "InsertNode");
  assert.ok(removeB && insertC);
  assert.equal(removeB.resource, insertB.node);
  assert.equal(projection.nodeIds.has(elB), false);
  assert.equal(projection.nodes.size, 2);
  recorded.length = 0;
  setCurrent(null);
  assert.equal(host.firstChild, null);
  const removeC = recorded.find((cmd): cmd is Extract<DomCommand, { readonly tag: "RemoveNode" }> => cmd.tag === "RemoveNode");
  assert.ok(removeC);
  assert.equal(removeC.resource, insertC.node);
  assert.equal(projection.nodeIds.has(elC), false);
  assert.equal(projection.nodes.size, 1);
  rootDispose();
  host.remove();
  assert.equal(projection.nodes.size, 0, "insert parent and child resources drain to 0 on dispose");
  assert.equal(projection.handlers.size, 0);
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("insert keeps stable DomResourceId across InsertNode and RemoveNode and drains to 0");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const domS = new JSDOM("");
  const docS = domS.window.document;
  const btn = docS.createElement("button");
  docS.body.appendChild(btn);
  const log: string[] = [];
  const clickOne = (): void => { log.push("click-1"); };
  const clickTwo = (): void => { log.push("click-2"); };
  const saveOne = (): void => { log.push("save-1"); };
  const saveTwo = (): void => { log.push("save-2"); };
  const captureOne = (): void => { log.push("capture-1"); };
  const [clickFn, setClickFn] = createSignal<(() => void) | null>(clickOne);
  const [saveFn, setSaveFn] = createSignal<(() => void) | null>(saveOne);
  const [captureFn, setCaptureFn] = createSignal<(() => void) | null>(captureOne);
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    projection = mountDomProjection({ document: docS });
    spread(btn, {
      get onClick() { return clickFn(); },
      get "on:save"() { return saveFn(); },
      get "oncapture:focus"() { return captureFn(); },
    });
  });
  assert.equal(projection.nodes.size, 1);
  assert.equal(projection.handlers.size, 3);
  btn.dispatchEvent(new domS.window.Event("click", { bubbles: true }));
  btn.dispatchEvent(new domS.window.Event("save"));
  btn.dispatchEvent(new domS.window.Event("focus"));
  assert.deepEqual(log, ["click-1", "save-1", "capture-1"]);

  setClickFn(clickTwo);
  setSaveFn(saveTwo);
  assert.equal(projection.handlers.size, 3, "replaced spread handlers release previous entries");
  assert.equal(projection.handlerIds.has(clickOne), false);
  assert.equal(projection.handlerIds.has(saveOne), false);
  btn.dispatchEvent(new domS.window.Event("click", { bubbles: true }));
  btn.dispatchEvent(new domS.window.Event("save"));
  assert.deepEqual(log, ["click-1", "save-1", "capture-1", "click-2", "save-2"]);

  rootDispose();
  assert.equal(projection.handlers.size, 0, "spread releases all remaining handlers on owner dispose");
  assert.equal(projection.nodes.size, 0, "spread releases retained node on owner dispose");
  assert.equal((btn as unknown as Record<string, unknown>)["$$click"], undefined);
  btn.dispatchEvent(new domS.window.Event("click", { bubbles: true }));
  btn.dispatchEvent(new domS.window.Event("save"));
  btn.dispatchEvent(new domS.window.Event("focus"));
  assert.deepEqual(log, ["click-1", "save-1", "capture-1", "click-2", "save-2"]);
  setCaptureFn(null);
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("spread releases event listeners and handlers on prop swap and owner dispose");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const domM = new JSDOM("");
  const docM = domM.window.document;
  const manualOnly = docM.createElement("div");
  const manualBound = docM.createElement("button");
  const manualHandler: EventListener = () => undefined;
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    projection = mountDomProjection({ document: docM });
    projection.nodes.set("manual-1", manualOnly);
    projection.nodes.set("manual-2", manualBound);
    projection.nodeIds.set(manualBound, "manual-2");
    projection.handlers.set("manual-h1", manualHandler);
    projection.handlerIds.set(manualHandler, "manual-h1");
    setAttribute(manualOnly, "data-ok", "1");
    setAttribute(manualBound, "data-ok", "2");
    addEventListener(manualBound, "ping", manualHandler);
  });
  rootDispose();
  assert.equal(projection.nodes.get("manual-1"), manualOnly, "manual node map entry must remain after dispose");
  assert.equal(projection.nodes.get("manual-2"), manualBound, "manual bi-directional node entry must remain after dispose");
  assert.equal(projection.nodeIds.get(manualBound), "manual-2");
  assert.equal(projection.nodes.size, 2);
  assert.equal(projection.handlers.get("manual-h1"), manualHandler, "manual handler entry must remain after dispose");
  assert.equal(projection.handlerIds.get(manualHandler), "manual-h1");
  assert.equal(projection.handlers.size, 1);
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("manual projection.nodes and projection.handlers entries survive release and dispose");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const domH = new JSDOM("");
  const docH = domH.window.document;
  const first = docH.createElement("button");
  const second = docH.createElement("button");
  docH.body.append(first, second);
  let calls = 0;
  const shared: EventListener = () => { calls += 1; };
  let projection!: DomProjection;
  let disposeFirst!: () => void;
  let disposeSecond!: () => void;
  let disposeParent!: () => void;
  createRoot(parentDispose => {
    disposeParent = parentDispose;
    projection = mountDomProjection({ document: docH });
    createRoot(d => {
      disposeFirst = d;
      addEventListener(first, "ping", shared);
    });
    createRoot(d => {
      disposeSecond = d;
      addEventListener(second, "ping", shared);
    });
  });
  assert.equal(projection.nodes.size, 2);
  assert.equal(projection.handlers.size, 1, "shared handler shares one projection handler entry");
  disposeFirst();
  assert.equal(projection.nodes.size, 1);
  assert.equal(projection.handlers.size, 1, "shared handler remains retained while second listener lives");
  first.dispatchEvent(new domH.window.Event("ping"));
  second.dispatchEvent(new domH.window.Event("ping"));
  assert.equal(calls, 1);
  disposeSecond();
  assert.equal(projection.nodes.size, 0);
  assert.equal(projection.handlers.size, 0, "shared handler releases once all listeners dispose");
  second.dispatchEvent(new domH.window.Event("ping"));
  assert.equal(calls, 1);
  disposeParent();
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("shared handler reference count retains entry until the last listener is removed");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const host = document.createElement("div");
  const btn = document.createElement("button");
  host.appendChild(btn);
  document.body.appendChild(host);
  let docAddCount = 0;
  const origAdd = document.addEventListener.bind(document);
  document.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    if (type === "dblclick") docAddCount += 1;
    return origAdd(type, listener, options);
  }) as typeof document.addEventListener;
  let fired = 0;
  let projection!: DomProjection;
  let parentDispose!: () => void;
  try {
    createRoot(disposeParent => {
      parentDispose = disposeParent;
      projection = mountDomProjection({ document });
      createRoot(disposeChild => {
        onCleanup(() => {
          insert(host, document.createElement("em"));
          spread(btn, { title: "during-dispose", onClick: () => { fired += 1; } });
          addEventListener(btn, "ping", () => { fired += 1; });
          delegateEvents(["dblclick"], document);
        });
        disposeChild();
        insert(host, document.createElement("strong"));
        spread(btn, { "data-after": "1", onClick: () => { fired += 1; } });
        addEventListener(btn, "ping", () => { fired += 1; });
        delegateEvents(["dblclick"], document);
      });
    });
  } finally {
    document.addEventListener = origAdd;
  }
  assert.equal(host.querySelector("em"), null, "insert during disposing must be ignored");
  assert.equal(host.querySelector("strong"), null, "insert after disposed must be ignored");
  assert.equal(btn.getAttribute("title"), null, "spread during disposing must be ignored");
  assert.equal(btn.getAttribute("data-after"), null, "spread after disposed must be ignored");
  assert.equal(docAddCount, 0, "delegateEvents on inactive owner must not attach document listener");
  assert.equal(projection.nodes.size, 0, "inactive owner calls must not retain nodes");
  assert.equal(projection.handlers.size, 0, "inactive owner calls must not retain handlers");
  btn.dispatchEvent(new window.Event("ping"));
  btn.dispatchEvent(new window.Event("click", { bubbles: true }));
  assert.equal(fired, 0);
  parentDispose();
  host.remove();
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("insert, spread, addEventListener, and delegateEvents no-op cleanly on disposing and disposed owners");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const host = document.createElement("div");
  document.body.appendChild(host);
  let projection!: DomProjection;
  createRoot(dispose => {
    projection = mountDomProjection({ document });
    insert(host, () => {
      dispose();
      return document.createElement("span");
    });
  });
  assert.equal(host.childNodes.length, 0, "self-disposing initial insert accessor must not append zombie node");
  assert.equal(projection.nodes.size, 0);

  const [step, setStep] = createSignal(0);
  const elA = document.createElement("span");
  const elB = document.createElement("span");
  createRoot(dispose => {
    projection = mountDomProjection({ document });
    insert(host, () => {
      if (step() === 1) {
        dispose();
        return elB;
      }
      return elA;
    });
    assert.equal(host.firstChild, elA);
    setStep(1);
  });
  assert.equal(host.childNodes.length, 0, "self-disposing re-run insert accessor must remove prior node and skip new node");
  assert.equal(projection.nodes.size, 0);

  const btn = document.createElement("button");
  host.appendChild(btn);
  let clicks = 0;
  const fn: EventListener = () => { clicks += 1; };
  createRoot(dispose => {
    projection = mountDomProjection({ document });
    spread(btn, {
      onClick: fn,
      get title() {
        dispose();
        return "zombie";
      },
    });
  });
  assert.equal(btn.getAttribute("title"), null);
  assert.equal(projection.nodes.size, 0);
  assert.equal(projection.handlers.size, 0);
  btn.dispatchEvent(new window.Event("click", { bubbles: true }));
  assert.equal(clicks, 0);

  const [phase, setPhase] = createSignal(0);
  createRoot(dispose => {
    projection = mountDomProjection({ document });
    spread(btn, {
      get onClick() {
        if (phase() === 1) dispose();
        return fn;
      },
    });
    assert.equal(projection.handlers.size, 1);
    setPhase(1);
  });
  assert.equal(projection.nodes.size, 0);
  assert.equal(projection.handlers.size, 0);
  btn.dispatchEvent(new window.Event("click", { bubbles: true }));
  assert.equal(clicks, 0);

  createRoot(dispose => {
    projection = mountDomProjection({ document });
    spread(btn, {
      get children() {
        dispose();
        return "ghost";
      },
      ref: () => { clicks += 100; },
      onClick: fn,
    });
  });
  assert.equal(btn.textContent, "");
  assert.equal(clicks, 0);
  assert.equal(projection.nodes.size, 0);
  assert.equal(projection.handlers.size, 0);

  createRoot(dispose => {
    let realBrowser = createBrowser(new Map(), new Map());
    let shouldDispose = true;
    const disposingBrowser = {
      apply(command: DomCommand) {
        return realBrowser.apply(command);
      },
      applySequence(commands: readonly DomCommand[]) {
        const res = realBrowser.applySequence(commands);
        if (shouldDispose && commands.some(cmd => cmd.tag === "Listen")) {
          shouldDispose = false;
          dispose();
        }
        return res;
      },
      cleanup(resource: DomResourceId) {
        realBrowser.cleanup(resource);
      },
    };
    projection = mountDomProjection({ document, browser: disposingBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    spread(btn, { "on:zap": fn });
  });
  assert.equal(projection.nodes.size, 0);
  assert.equal(projection.handlers.size, 0);
  btn.dispatchEvent(new window.Event("zap"));
  assert.equal(clicks, 0);

  host.remove();
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("self-disposing insert and spread callbacks leave zero zombie DOM nodes, listeners, or diagnostics");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const btn = document.createElement("button");
  document.body.appendChild(btn);
  const seen: unknown[] = [];
  const delegatedFn = function (this: unknown, ...args: unknown[]): void {
    seen.push({ self: this === btn, count: args.length, first: args[0] });
  };
  const plainFn = function (this: unknown, ...args: unknown[]): void {
    seen.push({ plain: true, self: this === btn, count: args.length, isEvent: args[0] instanceof window.Event });
  };
  const scrollFn = function (this: unknown, payload: unknown, event: Event): void {
    seen.push({ scroll: payload, self: this === btn, type: event.type });
  };
  const [clickProp, setClickProp] = createSignal<unknown>([delegatedFn, "alpha"]);
  const [scrollProp, setScrollProp] = createSignal<unknown>([scrollFn, "s1"]);
  let failListen = false;
  let failUnlisten = false;
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    let realBrowser = createBrowser(new Map(), new Map());
    const gatedBrowser = {
      apply(command: DomCommand) {
        return this.applySequence([command]).failure
          ? { tag: "Failed" as const, failure: { tag: "DomFailure" as const, message: "blocked" } }
          : { tag: "Applied" as const, value: undefined };
      },
      applySequence(commands: readonly DomCommand[]) {
        const appliedRecords: Array<{ readonly index: number; readonly command: DomCommand }> = [];
        for (let i = 0; i < commands.length; i += 1) {
          const cmd = commands[i];
          if ((failListen && cmd.tag === "Listen") || (failUnlisten && cmd.tag === "Unlisten")) {
            return { applied: appliedRecords, unapplied: commands.slice(i + 1), failure: { tag: "DomFailure" as const, message: `blocked ${cmd.tag}`, failedCommand: cmd } };
          }
          const step = realBrowser.apply(cmd);
          if (step.tag === "Failed") {
            return { applied: appliedRecords, unapplied: commands.slice(i + 1), failure: step.failure };
          }
          appliedRecords.push({ index: i, command: cmd });
        }
        return { applied: appliedRecords, unapplied: [] };
      },
      cleanup(resource: DomResourceId) {
        realBrowser.cleanup(resource);
      },
    };
    projection = mountDomProjection({ document, browser: gatedBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    spread(btn, {
      get onClick() { return clickProp(); },
      get onScroll() { return scrollProp(); },
    });
  });

  btn.dispatchEvent(new window.Event("click", { bubbles: true }));
  btn.dispatchEvent(new window.Event("scroll"));
  assert.deepEqual(seen, [
    { self: true, count: 2, first: "alpha" },
    { scroll: "s1", self: true, type: "scroll" },
  ]);

  seen.length = 0;
  setClickProp([delegatedFn, "beta"]);
  setScrollProp([scrollFn, "s2"]);
  btn.dispatchEvent(new window.Event("click", { bubbles: true }));
  btn.dispatchEvent(new window.Event("scroll"));
  assert.deepEqual(seen, [
    { self: true, count: 2, first: "beta" },
    { scroll: "s2", self: true, type: "scroll" },
  ], "delegated data must survive Unlisten+Listen swap and non-delegated tuple must wrap payload");

  failUnlisten = true;
  setClickProp([delegatedFn, "blocked-unlisten"]);
  assert.equal((btn as unknown as Record<string, unknown>)["$$clickData"], "beta", "failed Unlisten must not corrupt delegated data");
  drainEvaluationDiagnostics();
  failUnlisten = false;

  failListen = true;
  setClickProp([delegatedFn, "blocked-listen"]);
  assert.equal((btn as unknown as Record<string, unknown>)["$$clickData"], undefined, "failed Listen must not write new delegated data");
  drainEvaluationDiagnostics();
  failListen = false;

  seen.length = 0;
  setClickProp([delegatedFn, "gamma"]);
  btn.dispatchEvent(new window.Event("click", { bubbles: true }));
  assert.deepEqual(seen, [{ self: true, count: 2, first: "gamma" }]);

  seen.length = 0;
  setClickProp(plainFn);
  assert.equal((btn as unknown as Record<string, unknown>)["$$clickData"], undefined, "switching from tuple to plain handler must clear $$clickData");
  btn.dispatchEvent(new window.Event("click", { bubbles: true }));
  assert.deepEqual(seen, [{ plain: true, self: true, count: 1, isEvent: true }]);

  rootDispose();
  btn.remove();
  assert.equal(projection.nodes.size, 0);
  assert.equal(projection.handlers.size, 0);
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("spread preserves delegated tuple data, clears stale data, and wraps non-delegated tuple handlers");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const a = document.createElement("i");
  const c = document.createElement("b");
  const [items, setItems] = createSignal<Node[] | null>([a, a, c]);
  const recorded: DomCommand[] = [];
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    let realBrowser = createBrowser(new Map(), new Map());
    const spyBrowser = {
      apply(command: DomCommand) {
        recorded.push(command);
        return realBrowser.apply(command);
      },
      applySequence(commands: readonly DomCommand[]) {
        recorded.push(...commands);
        return realBrowser.applySequence(commands);
      },
      cleanup(resource: DomResourceId) {
        realBrowser.cleanup(resource);
      },
    };
    projection = mountDomProjection({ document, browser: spyBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    insert(host, () => items());
  });
  assert.deepEqual(Array.from(host.childNodes), [a, c]);
  assert.equal(projection.nodes.size, 3, "duplicate node in [a, a, c] retains one entry per unique node");
  recorded.length = 0;
  setItems(null);
  const removes = recorded.filter(cmd => cmd.tag === "RemoveNode");
  assert.equal(removes.length, 2, "duplicate node must only emit one RemoveNode");
  assert.equal(host.childNodes.length, 0);
  assert.equal(projection.nodes.size, 1);
  rootDispose();
  host.remove();
  assert.equal(projection.nodes.size, 0);
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("insert deduplicates duplicate node entries in [a, a, c] without double RemoveNode");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const first = document.createElement("span");
  first.textContent = "first";
  const second = document.createElement("em");
  second.textContent = "second";
  const [content, setContent] = createSignal<unknown>("one");
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    projection = mountDomProjection({ document });
    spread(host, {
      get children() { return content(); },
    });
  });
  assert.equal(host.textContent, "one");
  setContent("two");
  assert.equal(host.textContent, "two");
  setContent(first);
  assert.equal(host.firstChild, first);
  setContent([first, second]);
  assert.deepEqual(Array.from(host.childNodes), [first, second]);
  setContent(null);
  assert.equal(host.childNodes.length, 0);
  rootDispose();
  host.remove();
  assert.equal(projection.nodes.size, 0);
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("spread reactive children updates across text, nodes, arrays, and null without double removal");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const btn = document.createElement("button");
  document.body.appendChild(btn);
  const calls: string[] = [];
  const fn1: EventListener = () => { calls.push("fn1"); };
  const fn2: EventListener = () => { calls.push("fn2"); };
  const [handler, setHandler] = createSignal<EventListener>(fn1);
  const [title, setTitle] = createSignal("t1");
  const [retryTick, setRetryTick] = createSignal(0);
  let throwTitle = false;
  let blockListen = false;
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    let realBrowser = createBrowser(new Map(), new Map());
    const gatedBrowser = {
      apply(command: DomCommand) {
        return realBrowser.apply(command);
      },
      applySequence(commands: readonly DomCommand[]) {
        const appliedRecords: Array<{ readonly index: number; readonly command: DomCommand }> = [];
        for (let i = 0; i < commands.length; i += 1) {
          const cmd = commands[i];
          if (blockListen && cmd.tag === "Listen") {
            return { applied: appliedRecords, unapplied: commands.slice(i + 1), failure: { tag: "DomFailure" as const, message: "listen blocked", failedCommand: cmd } };
          }
          const step = realBrowser.apply(cmd);
          if (step.tag === "Failed") {
            return { applied: appliedRecords, unapplied: commands.slice(i + 1), failure: step.failure };
          }
          appliedRecords.push({ index: i, command: cmd });
        }
        return { applied: appliedRecords, unapplied: [] };
      },
      cleanup(resource: DomResourceId) {
        realBrowser.cleanup(resource);
      },
    };
    projection = mountDomProjection({ document, browser: gatedBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    spread(btn, {
      get "on:go"() {
        retryTick();
        return handler();
      },
      get title() {
        const nextTitle = title();
        if (throwTitle) throw new Error("getter boom");
        return nextTitle;
      },
    });
  });

  throwTitle = true;
  setHandler(fn2);
  assert.equal(drainEvaluationDiagnostics().some(f => f.tag === "SubscriberFailure"), true);
  assert.equal(projection.handlers.size, 1, "getter exception must not leak new handler");
  btn.dispatchEvent(new window.Event("go"));
  assert.deepEqual(calls, ["fn1"], "prior listener stays active after getter exception");

  throwTitle = false;
  blockListen = true;
  setTitle("t2");
  assert.equal(drainEvaluationDiagnostics().some(f => f.tag === "SubscriberFailure"), true);
  assert.equal(projection.handlers.size, 0, "applied Unlisten releases fn1 and failed Listen releases fn2");
  assert.equal(btn.getAttribute("title"), "t1", "unapplied trailing SetAttribute does not run");

  blockListen = false;
  setRetryTick(1);
  assert.equal(projection.handlers.size, 1, "same fn2 reference re-registers after recovery because prevProps deleted on:go");
  assert.equal(btn.getAttribute("title"), "t2", "unapplied title retries and applies after recovery");
  btn.dispatchEvent(new window.Event("go"));
  assert.deepEqual(calls, ["fn1", "fn2"]);

  rootDispose();
  btn.remove();
  assert.equal(projection.nodes.size, 0);
  assert.equal(projection.handlers.size, 0);
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("spread commits prevProps only for applied commands so listeners and attributes recover after failures");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const host = document.createElement("div");
  const btn = document.createElement("button");
  const child = document.createElement("span");
  host.appendChild(btn);
  document.body.appendChild(host);
  const [ready, setReady] = createSignal(false);
  let calls = 0;
  const failures: string[] = [];
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    createEffect(() => {
      if (!ready()) return;
      addEventListener(btn, "ping", () => { calls += 1; });
      insert(host, child);
      spread(btn, { "on:pong": () => { calls += 1; } }, false, true);
    });
    let realBrowser = createBrowser(new Map(), new Map());
    const spyBrowser = {
      apply(command: DomCommand) {
        const res = realBrowser.apply(command);
        if (res.tag === "Failed") failures.push(res.failure.tag === "DomFailure" ? res.failure.message : res.failure.tag);
        return res;
      },
      applySequence(commands: readonly DomCommand[]) {
        const res = realBrowser.applySequence(commands);
        if (res.failure) failures.push(res.failure.tag === "DomFailure" ? res.failure.message : res.failure.tag);
        return res;
      },
      cleanup(resource: DomResourceId) {
        realBrowser.cleanup(resource);
      },
    };
    projection = mountDomProjection({ document, browser: spyBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
  });
  setReady(true);
  assert.equal(host.contains(child), true);
  btn.dispatchEvent(new window.Event("ping"));
  btn.dispatchEvent(new window.Event("pong"));
  assert.equal(calls, 2);
  rootDispose();
  assert.deepEqual(failures, [], "earlier sibling effect Unlisten and RemoveNode must not fail with unavailable resource");
  assert.equal(host.contains(child), false);
  assert.equal(projection.nodes.size, 0);
  assert.equal(projection.handlers.size, 0);
  btn.dispatchEvent(new window.Event("ping"));
  btn.dispatchEvent(new window.Event("pong"));
  assert.equal(calls, 2);
  host.remove();
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("releaseAllManaged defers owned entries so sibling effects registered before mountDomProjection clean up cleanly");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const btn = document.createElement("button");
  document.body.appendChild(btn);
  let failListen = false;
  const log: unknown[] = [];
  const fn1 = (data: unknown): void => { log.push(["fn1", data]); };
  const fn2 = (data: unknown): void => { log.push(["fn2", data]); };
  const fn3 = (...args: unknown[]): void => { log.push(["fn3", args.length]); };
  const listenerObj: EventListenerObject = { handleEvent() { log.push("obj"); } };
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    let realBrowser = createBrowser(new Map(), new Map());
    const gatedBrowser = {
      apply(command: DomCommand) {
        return realBrowser.apply(command);
      },
      applySequence(commands: readonly DomCommand[]) {
        if (failListen && commands.some(cmd => cmd.tag === "Listen")) {
          return { applied: [], unapplied: commands.slice(1), failure: { tag: "DomFailure" as const, message: "listen fail", failedCommand: commands[0] } };
        }
        return realBrowser.applySequence(commands);
      },
      cleanup(resource: DomResourceId) {
        realBrowser.cleanup(resource);
      },
    };
    projection = mountDomProjection({ document, browser: gatedBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    assert.throws(() => addEventListener(btn, "click", undefined as unknown as EventListener, true), TypeError);
    assert.throws(() => addEventListener(btn, "click", [undefined as unknown as EventListener, "x"], true), TypeError);
    assert.throws(() => addEventListener(btn, "ping", null as unknown as EventListener, false), TypeError);
    assert.equal(projection.nodes.size, 0, "invalid handler must not leak retainedNode");
    assert.equal(projection.handlers.size, 0);

    addEventListener(btn, "ping", listenerObj);
    btn.dispatchEvent(new window.Event("ping"));
    assert.deepEqual(log, ["obj"]);

    addEventListener(btn, "click", [fn1 as EventListener, "first"], true);
    assert.equal((btn as unknown as Record<string, unknown>)["$$clickData"], "first");
    failListen = true;
    assert.throws(() => addEventListener(btn, "click", [fn2 as EventListener, "second"], true), DomProjectionError);
    failListen = false;
    assert.equal((btn as unknown as Record<string, unknown>)["$$clickData"], "first", "failed delegated Listen must keep prior $$clickData");
    assert.equal(projection.handlers.size, 2);

    addEventListener(btn, "click", fn3 as EventListener, true);
    assert.equal((btn as unknown as Record<string, unknown>)["$$clickData"], undefined, "overwriting with plain delegated handler clears $$clickData");
    btn.dispatchEvent(new window.Event("click", { bubbles: true }));
    assert.deepEqual(log, ["obj", ["fn3", 1]]);
  });
  rootDispose();
  btn.remove();
  assert.equal(projection.nodes.size, 0);
  assert.equal(projection.handlers.size, 0);
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("addEventListener validates handlers before retaining and commits delegated data only after Listen succeeds");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const elA = document.createElement("span");
  const elB = document.createElement("span");
  const elC = document.createElement("span");
  const [single, setSingle] = createSignal<unknown>(elA);
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    projection = mountDomProjection({ document });
    insert(host, () => single());
  });
  const idA = projection.nodeIds.get(elA);
  assert.ok(idA);
  setSingle({ toString() { throw new Error("str boom"); } });
  assert.equal(drainEvaluationDiagnostics().some(f => f.tag === "SubscriberFailure"), true);
  assert.equal(host.firstChild, elA, "String(item) failure must keep previous node in DOM");
  assert.equal(projection.nodeIds.get(elA), idA, "String(item) failure must preserve previous node retention");
  assert.equal(projection.nodes.size, 2);
  setSingle(elB);
  assert.equal(host.firstChild, elB);
  assert.equal(projection.nodeIds.has(elA), false);
  rootDispose();
  assert.equal(projection.nodes.size, 0);

  const [list, setList] = createSignal<Node[] | null>([elA, elB]);
  let blockRemoveId: DomResourceId | undefined;
  const recordedRemoves: DomResourceId[] = [];
  createRoot(dispose => {
    rootDispose = dispose;
    let realBrowser = createBrowser(new Map(), new Map());
    const gatedBrowser = {
      apply(command: DomCommand) {
        return realBrowser.apply(command);
      },
      applySequence(commands: readonly DomCommand[]) {
        const appliedRecords: Array<{ readonly index: number; readonly command: DomCommand }> = [];
        for (let i = 0; i < commands.length; i += 1) {
          const cmd = commands[i];
          if (cmd.tag === "RemoveNode" && cmd.resource === blockRemoveId) {
            return { applied: appliedRecords, unapplied: commands.slice(i + 1), failure: { tag: "DomFailure" as const, message: "remove blocked", failedCommand: cmd } };
          }
          const step = realBrowser.apply(cmd);
          if (step.tag === "Failed") {
            return { applied: appliedRecords, unapplied: commands.slice(i + 1), failure: step.failure };
          }
          if (cmd.tag === "RemoveNode") recordedRemoves.push(cmd.resource);
          appliedRecords.push({ index: i, command: cmd });
        }
        return { applied: appliedRecords, unapplied: [] };
      },
      cleanup(resource: DomResourceId) {
        realBrowser.cleanup(resource);
      },
    };
    projection = mountDomProjection({ document, browser: gatedBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    insert(host, () => list());
  });
  const idB = projection.nodeIds.get(elB);
  assert.ok(idB);
  blockRemoveId = idB;
  setList([elC]);
  assert.equal(drainEvaluationDiagnostics().some(f => f.tag === "SubscriberFailure"), true);
  assert.equal(projection.nodeIds.has(elA), false, "removed node elA must be released immediately");
  assert.equal(projection.nodeIds.has(elC), false, "uninserted node elC must be released immediately");
  assert.equal(projection.nodeIds.get(elB), idB, "unremoved node elB must stay retained with the same DomResourceId");
  assert.deepEqual(Array.from(host.childNodes), [elB]);
  assert.equal(projection.nodes.size, 2);

  blockRemoveId = undefined;
  recordedRemoves.length = 0;
  setList(null);
  assert.deepEqual(recordedRemoves, [idB], "subsequent removal uses the preserved DomResourceId for elB");
  assert.equal(host.childNodes.length, 0);
  assert.equal(projection.nodes.size, 1);
  rootDispose();
  host.remove();
  assert.equal(projection.nodes.size, 0);
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("placeNodes preserves prior nodes on String(item) error and partial RemoveNode failure");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const a = document.createElement("span");
  const b = document.createElement("span");
  const c = document.createElement("span");
  host.append(a, c);
  const removedInitial: DomResourceId[] = [];
  let projection!: DomProjection;
  createRoot(dispose => {
    let realBrowser = createBrowser(new Map(), new Map());
    const spyBrowser = {
      apply(command: DomCommand) { return realBrowser.apply(command); },
      applySequence(commands: readonly DomCommand[]) {
        for (const cmd of commands) if (cmd.tag === "RemoveNode") removedInitial.push(cmd.resource);
        return realBrowser.applySequence(commands);
      },
      cleanup(resource: DomResourceId) { realBrowser.cleanup(resource); },
    };
    projection = mountDomProjection({ document, browser: spyBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    insert(host, () => {
      dispose();
      return null;
    }, undefined, [a, a, c]);
  });
  assert.equal(removedInitial.length, 2, "removeAndRelease deduplicates initial [a, a, c]");
  assert.equal(host.childNodes.length, 0);
  assert.equal(projection.nodes.size, 0);

  let disposeList!: () => void;
  createRoot(dispose => {
    disposeList = dispose;
    projection = mountDomProjection({ document });
    insert(host, [a, b, c]);
  });
  a.remove();
  disposeList();
  assert.equal(host.contains(b), false, "externally removed first node must not block removing b");
  assert.equal(host.contains(c), false, "externally removed first node must not block removing c");
  assert.equal(projection.nodes.size, 0);

  const reinsertNode = document.createElement("em");
  const unavailableFailures: string[] = [];
  const [phase, setPhase] = createSignal(0);
  createRoot(dispose => {
    let realBrowser = createBrowser(new Map(), new Map());
    let triggerDispose = false;
    const midDisposeBrowser = {
      apply(command: DomCommand) { return realBrowser.apply(command); },
      applySequence(commands: readonly DomCommand[]) {
        const res = realBrowser.applySequence(commands);
        if (res.failure && res.failure.tag === "DomFailure" && res.failure.message.includes("unavailable")) {
          unavailableFailures.push(res.failure.message);
        }
        if (triggerDispose && commands.some(cmd => cmd.tag === "InsertNode")) {
          triggerDispose = false;
          dispose();
          projection.nodes.clear();
        }
        return res;
      },
      cleanup(resource: DomResourceId) { realBrowser.cleanup(resource); },
    };
    projection = mountDomProjection({ document, browser: midDisposeBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    insert(host, () => {
      phase();
      return reinsertNode;
    });
    triggerDispose = true;
    setPhase(1);
  });
  assert.deepEqual(unavailableFailures, [], "mid-applySequence dispose rollback must re-retain released node id");
  assert.equal(host.contains(reinsertNode), false, "rolled-back node must be removed from DOM");
  assert.equal(projection.nodes.size, 0);

  host.remove();
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("removeAndRelease deduplicates initial nodes, isolates per-node failures, and re-retains during rollback");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const btn = document.createElement("button");
  const listenerObj: EventListenerObject = { handleEvent() { return undefined; } };
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    projection = mountDomProjection({ document });
    assert.throws(
      () => addEventListener(btn, "click", listenerObj, true),
      error => error instanceof TypeError && error.message === "Delegated event listener must be a function",
    );
    assert.equal(projection.nodes.size, 0, "rejected delegated EventListenerObject must not retain node");
    assert.equal(projection.handlers.size, 0);
  });
  rootDispose();
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("addEventListener rejects non-array EventListenerObject when delegate is true");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const [count, setCount] = createSignal(1);
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    projection = mountDomProjection({ document });
    spread(host, { children: () => count() });
  });
  assert.equal(host.textContent, "1");
  setCount(2);
  assert.equal(host.textContent, "2", "spread unwraps and tracks function-valued children");
  rootDispose();
  assert.equal(host.childNodes.length, 0);
  assert.equal(projection.nodes.size, 0);

  createRoot(dispose => {
    rootDispose = dispose;
    projection = mountDomProjection({ document });
    spread(host, { children: () => () => count() * 10 });
  });
  assert.equal(host.textContent, "20");
  setCount(3);
  assert.equal(host.textContent, "30", "spread unwraps nested function-valued children");
  rootDispose();
  host.remove();
  assert.equal(projection.nodes.size, 0);
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("spread unwraps and reactively tracks function-valued children");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const el = document.createElement("div");
  document.body.appendChild(el);
  let failClass: string | undefined;
  let failStyleProp: string | undefined;
  const [cls, setCls] = createSignal<Record<string, unknown> | undefined>({ a: true });
  const [sty, setSty] = createSignal<string | Record<string, string | null> | undefined>("color: red");
  const [hasClassList, setHasClassList] = createSignal(true);
  const [hasStyle, setHasStyle] = createSignal(true);
  const [tick, setTick] = createSignal(0);
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    let realBrowser = createBrowser(new Map(), new Map());
    const gatedBrowser = {
      apply(command: DomCommand) { return realBrowser.apply(command); },
      applySequence(commands: readonly DomCommand[]) {
        const appliedRecords: Array<{ readonly index: number; readonly command: DomCommand }> = [];
        for (let i = 0; i < commands.length; i += 1) {
          const cmd = commands[i];
          if (cmd.tag === "ToggleClass" && cmd.name === failClass) {
            return { applied: appliedRecords, unapplied: commands.slice(i + 1), failure: { tag: "DomFailure" as const, message: "class blocked", failedCommand: cmd } };
          }
          if ((cmd.tag === "SetStyleProperty" || cmd.tag === "RemoveStyle") && cmd.name === failStyleProp) {
            return { applied: appliedRecords, unapplied: commands.slice(i + 1), failure: { tag: "DomFailure" as const, message: "style blocked", failedCommand: cmd } };
          }
          const step = realBrowser.apply(cmd);
          if (step.tag === "Failed") return { applied: appliedRecords, unapplied: commands.slice(i + 1), failure: step.failure };
          appliedRecords.push({ index: i, command: cmd });
        }
        return { applied: appliedRecords, unapplied: [] };
      },
      cleanup(resource: DomResourceId) { realBrowser.cleanup(resource); },
    };
    projection = mountDomProjection({ document, browser: gatedBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    const dynamicProps = new Proxy<Record<string, unknown>>({}, {
      ownKeys() {
        tick();
        const keys: string[] = [];
        if (hasClassList()) keys.push("classList");
        if (hasStyle()) keys.push("style");
        return keys;
      },
      getOwnPropertyDescriptor(_target, key) {
        if ((key === "classList" && hasClassList()) || (key === "style" && hasStyle())) {
          return { enumerable: true, configurable: true };
        }
        return undefined;
      },
      has(_target, key) {
        if (key === "classList") return hasClassList();
        if (key === "style") return hasStyle();
        return false;
      },
      get(_target, key) {
        if (key === "classList") return cls();
        if (key === "style") return sty();
        return undefined;
      },
    });
    spread(el, dynamicProps, false, true);
  });

  failClass = "c";
  setCls({ b: true, c: true });
  assert.equal(drainEvaluationDiagnostics().some(f => f.tag === "SubscriberFailure"), true);
  assert.equal(el.classList.contains("a"), false);
  assert.equal(el.classList.contains("b"), true);
  assert.equal(el.classList.contains("c"), false);
  failClass = undefined;
  setCls({ a: true });
  assert.equal(el.classList.contains("a"), true);
  assert.equal(el.classList.contains("b"), false, "reverting after partial classList failure must clear applied b");

  setCls({ a: true, b: true });
  failClass = "b";
  setHasClassList(false);
  assert.equal(drainEvaluationDiagnostics().some(f => f.tag === "SubscriberFailure"), true);
  assert.equal(el.classList.contains("a"), false);
  assert.equal(el.classList.contains("b"), true);
  failClass = undefined;
  setTick(1);
  assert.equal(el.classList.contains("b"), false, "retrying after partial classList removal clears remaining b");

  failStyleProp = "margin-top";
  setSty({ "background-color": "blue", "margin-top": "4px" });
  assert.equal(drainEvaluationDiagnostics().some(f => f.tag === "SubscriberFailure"), true);
  assert.equal(el.style.getPropertyValue("color"), "");
  assert.equal(el.style.getPropertyValue("background-color"), "blue");
  assert.equal(el.style.getPropertyValue("margin-top"), "");
  failStyleProp = undefined;
  setSty({ color: "red" });
  assert.equal(el.style.getPropertyValue("background-color"), "", "reverting after partial style failure must clear applied background-color");
  assert.equal(el.style.getPropertyValue("color"), "red");

  setSty({ color: "red", "padding-top": "2px" });
  failStyleProp = "padding-top";
  setHasStyle(false);
  assert.equal(drainEvaluationDiagnostics().some(f => f.tag === "SubscriberFailure"), true);
  assert.equal(el.style.getPropertyValue("color"), "");
  assert.equal(el.style.getPropertyValue("padding-top"), "2px");
  failStyleProp = undefined;
  setTick(2);
  assert.equal(el.style.getPropertyValue("padding-top"), "", "retrying after partial style removal clears remaining padding-top");

  rootDispose();
  el.remove();
  assert.equal(projection.nodes.size, 0);
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("spread tracks partially applied classList and style commands across update and removal failures");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const domD = new JSDOM("");
  const docD = domD.window.document;
  const added: string[] = [];
  const removed: string[] = [];
  const origAdd = docD.addEventListener.bind(docD);
  const origRemove = docD.removeEventListener.bind(docD);
  let disposeOwnerFn: (() => void) | undefined;
  docD.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    added.push(type);
    const out = origAdd(type, listener, options);
    if (type === "click" && disposeOwnerFn) {
      const fn = disposeOwnerFn;
      disposeOwnerFn = undefined;
      fn();
    }
    return out;
  }) as typeof docD.addEventListener;
  docD.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    removed.push(type);
    return origRemove(type, listener, options);
  }) as typeof docD.removeEventListener;

  createRoot(dispose => {
    disposeOwnerFn = dispose;
    delegateEvents(["click", "keydown"], docD);
  });
  assert.deepEqual(added, ["click"], "self-disposal must stop remaining delegateEvents registrations");
  assert.deepEqual(removed, ["click"], "self-disposed delegated listener must be released immediately");
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("delegateEvents releases listener immediately and halts on synchronous self-disposal");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const host = document.createElement("div");
  const btn = document.createElement("button");
  host.appendChild(btn);
  document.body.appendChild(host);
  let projection!: DomProjection;
  createRoot(disposeOuter => {
    projection = mountDomProjection({ document });
    createEffect(() => {
      insert(host, () => {
        disposeOuter();
        return document.createElement("span");
      });
    });
  });
  assert.equal(host.querySelector("span"), null, "outer dispose during running effect must abort insert");
  assert.equal(projection.nodes.size, 0);

  let refCalls = 0;
  let getterAfterDispose = 0;
  createRoot(disposeOuter => {
    projection = mountDomProjection({ document });
    createEffect(() => {
      spread(btn, {
        get children() {
          disposeOuter();
          return "ghost";
        },
        ref: () => { refCalls += 1; },
        get title() {
          getterAfterDispose += 1;
          return "ghost";
        },
      });
    });
  });
  assert.equal(btn.textContent, "");
  assert.equal(refCalls, 0, "ref must not run after ancestor owner disposal inside running effect");
  assert.equal(getterAfterDispose, 0, "attribute getter must not run after ancestor owner disposal");
  assert.equal(btn.getAttribute("title"), null);
  assert.equal(projection.nodes.size, 0);

  let stayCalls = 0;
  let goCalls = 0;
  let checkedBeforeEffectExit = false;
  const stayFn: EventListener = () => { stayCalls += 1; };
  const goFn1: EventListener = () => { goCalls += 1; };
  const goFn2: EventListener = () => { goCalls += 10; };
  createRoot(disposeOuter => {
    let realBrowser = createBrowser(new Map(), new Map());
    let disposeOnNextListen = false;
    const outerDisposingBrowser = {
      apply(command: DomCommand) { return realBrowser.apply(command); },
      applySequence(commands: readonly DomCommand[]) {
        const res = realBrowser.applySequence(commands);
        if (disposeOnNextListen && commands.some(cmd => cmd.tag === "Listen")) {
          disposeOnNextListen = false;
          disposeOuter();
        }
        return res;
      },
      cleanup(resource: DomResourceId) { realBrowser.cleanup(resource); },
    };
    projection = mountDomProjection({ document, browser: outerDisposingBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    createEffect(() => {
      const [goHandler, setGoHandler] = createSignal<EventListener>(goFn1);
      spread(btn, {
        "on:stay": stayFn,
        get "on:go"() { return goHandler(); },
      }, false, true);
      assert.equal(projection.handlers.size, 2);
      disposeOnNextListen = true;
      setGoHandler(goFn2);
      assert.equal(projection.handlers.size, 0, "ancestor dispose rollback must release all handlers before outer effect exits");
      btn.dispatchEvent(new window.Event("stay"));
      btn.dispatchEvent(new window.Event("go"));
      assert.equal(stayCalls, 0, "on:stay must not fire before outer effect exits");
      assert.equal(goCalls, 0, "on:go must not fire before outer effect exits");
      checkedBeforeEffectExit = true;
    });
  });
  assert.equal(checkedBeforeEffectExit, true);
  assert.equal(projection.nodes.size, 0);
  assert.equal(projection.handlers.size, 0);
  btn.dispatchEvent(new window.Event("stay"));
  btn.dispatchEvent(new window.Event("go"));
  assert.equal(stayCalls, 0, "untouched pre-existing listener must remain unlistened after outer effect exits");
  assert.equal(goCalls, 0, "newly applied listener must remain rolled back after outer effect exits");

  const [proxyTick, setProxyTick] = createSignal(0);
  let disposeInHas: (() => void) | undefined;
  let proxyGetsAfterHas = 0;
  createRoot(dispose => {
    projection = mountDomProjection({ document });
    const proxy = new Proxy<Record<string, unknown>>({ title: "initial" }, {
      has(target, key) {
        if (key === "title" && disposeInHas) {
          const fn = disposeInHas;
          disposeInHas = undefined;
          fn();
        }
        return key in target;
      },
      get(target, key) {
        if (key === "title") {
          proxyTick();
          if (disposeInHas === undefined && proxyTick() > 0) proxyGetsAfterHas += 1;
        }
        return target[key as string];
      },
    });
    spread(btn, proxy, false, true);
    disposeInHas = dispose;
    setProxyTick(1);
  });
  assert.equal(proxyGetsAfterHas, 0, "self-disposal in Proxy has trap returning true must abort before prop reads");
  assert.equal(projection.nodes.size, 0);

  host.remove();
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("isInactiveOwner traverses ancestor owners and Proxy has-trap self-disposal aborts cleanly");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const btn = document.createElement("button");
  document.body.appendChild(btn);
  const fired: string[] = [];
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    let realBrowser = createBrowser(new Map(), new Map());
    const partialUnlistenBrowser = {
      apply(command: DomCommand) { return realBrowser.apply(command); },
      applySequence(commands: readonly DomCommand[]) {
        const appliedRecords: Array<{ readonly index: number; readonly command: DomCommand }> = [];
        for (let i = 0; i < commands.length; i += 1) {
          const cmd = commands[i];
          if (cmd.tag === "Unlisten" && cmd.name === "ev-a") {
            return { applied: appliedRecords, unapplied: commands.slice(i + 1), failure: { tag: "DomFailure" as const, message: "unlisten ev-a failed", failedCommand: cmd } };
          }
          const step = realBrowser.apply(cmd);
          if (step.tag === "Failed") return { applied: appliedRecords, unapplied: commands.slice(i + 1), failure: step.failure };
          appliedRecords.push({ index: i, command: cmd });
        }
        return { applied: appliedRecords, unapplied: [] };
      },
      cleanup(resource: DomResourceId) { realBrowser.cleanup(resource); },
    };
    projection = mountDomProjection({ document, browser: partialUnlistenBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    spread(btn, {
      "on:ev-a": () => { fired.push("a"); },
      "on:ev-b": () => { fired.push("b"); },
      "on:ev-c": () => { fired.push("c"); },
    }, false, true);
  });
  rootDispose();
  btn.dispatchEvent(new window.Event("ev-b"));
  btn.dispatchEvent(new window.Event("ev-c"));
  assert.deepEqual(fired, [], "failing first Unlisten must not block unlistening ev-b and ev-c");
  assert.equal(projection.nodes.size, 0);
  assert.equal(projection.handlers.size, 0);
  btn.remove();
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  const unlistenLifecycle = drainLifecycleDiagnostics();
  assert.equal(unlistenLifecycle.length, 1, "DomFailure during Unlisten cleanup must be recorded as CleanupFailure");
  assert.equal(unlistenLifecycle[0].tag, "CleanupFailure");
  if (unlistenLifecycle[0].tag === "CleanupFailure") {
    assert.ok(unlistenLifecycle[0].error instanceof DomProjectionError);
    assert.equal(unlistenLifecycle[0].error.failure.tag, "DomFailure");
    if (unlistenLifecycle[0].error.failure.tag === "DomFailure") {
      assert.equal(unlistenLifecycle[0].error.failure.message, "unlisten ev-a failed");
      assert.equal(unlistenLifecycle[0].error.failure.failedCommand?.tag, "Unlisten");
      if (unlistenLifecycle[0].error.failure.failedCommand?.tag === "Unlisten") {
        assert.equal(unlistenLifecycle[0].error.failure.failedCommand.name, "ev-a");
      }
    }
  }
  ok("spread onCleanup executes Unlisten per listener and records non-external DomFailure as CleanupFailure");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const extractDomImports = (compiledCode: string): Array<{ readonly exported: string; readonly local: string }> => {
    const imports: Array<{ readonly exported: string; readonly local: string }> = [];
    for (const block of compiledCode.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']@barineco\/basalt-dom["'];?/g)) {
      for (const raw of block[1].split(",")) {
        const trimmed = raw.trim();
        if (!trimmed) continue;
        const parts = trimmed.split(/\s+as\s+/);
        const exported = parts[0].trim();
        const local = (parts[1] ?? parts[0]).trim();
        imports.push({ exported, local });
      }
    }
    return imports;
  };
  const exhaustiveSource = `
interface Props {
  c: () => string | null | undefined;
  s: () => string | Record<string, string | null> | null;
  b: () => unknown;
  x: () => string;
  cl: () => Record<string, unknown>;
  f: (...args: unknown[]) => void;
  extra: Record<string, unknown>;
}
const Comp = (props: { children?: unknown; label?: string | null }) => <div>{props.children}</div>;
const dir = (_el: Element, _val: () => number) => undefined;
let refHolder: Element | undefined;
export const All = (p: Props) => (
  <>
    <div
      style={{ color: p.c(), "--x": p.c() }}
      style:padding={p.c()}
      classList={{ a: p.b() }}
      class:active={p.b()}
      class={p.c()}
      attr:data-x={p.x()}
      use:dir={1}
      ref={refHolder}
      onClick={[p.f, 1]}
      onMouseDown={p.f}
      on:foo={p.f}
      oncapture:bar={p.f}
    />
    <div style={p.s()} classList={p.cl()} ref={(el: Element) => { refHolder = el; }} />
    <div {...p.extra} id={p.x()} />
    <button bool:disabled={p.b()} />
    <input prop:value={p.x()} />
    <svg style={{ fill: p.c() }} style:stroke={p.c()}>
      <use xlink:href={p.x()} />
    </svg>
    <math><mi>{p.c()}</mi></math>
    <my-widget foo={p.x()} bool:open={p.b()} />
    <Comp {...p.extra} label={p.c()}>{p.b() ? <span>{p.c()}</span> : null}</Comp>
  </>
);
`;
  const compiledAll = compile(exhaustiveSource, { filename: "exhaustive.tsx" }).code;
  const importedSpecs = extractDomImports(compiledAll);
  assert.ok(importedSpecs.length > 0);
  const exportMap = domExports as Readonly<Record<string, unknown>>;
  const importedNames = new Set<string>();
  for (const spec of importedSpecs) {
    assert.equal(Object.prototype.hasOwnProperty.call(exportMap, spec.exported), true, `missing @barineco/basalt-dom export: ${spec.exported}`);
    assert.equal(typeof exportMap[spec.exported], "function", `expected function export: ${spec.exported}`);
    importedNames.add(spec.exported);
  }
  for (const required of [
    "template",
    "insert",
    "effect",
    "memo",
    "createComponent",
    "use",
    "addEventListener",
    "delegateEvents",
    "setAttribute",
    "setAttributeNS",
    "setBoolAttribute",
    "setStyleProperty",
    "className",
    "classList",
    "style",
    "spread",
    "mergeProps",
  ]) {
    assert.equal(importedNames.has(required), true, `exhaustive fixture must exercise helper: ${required}`);
  }

  const e2eSource = `
interface DynamicProps {
  color: () => string | null | undefined;
  token: () => string | null | undefined;
  fill: () => string | null | undefined;
  disabled: () => unknown;
}
export const DynamicView = (p: DynamicProps) => (
  <section>
    <div id="styled" style={{ color: p.color(), "--x": p.token() }} />
    <svg id="vector" style={{ fill: p.fill() }} />
    <button id="toggle" bool:disabled={p.disabled()} />
  </section>
);
`;
  const compiledE2e = compile(e2eSource, { filename: "dynamic-e2e.tsx" }).code;
  const e2eSpecs = extractDomImports(compiledE2e);
  assert.equal(e2eSpecs.some(s => s.exported === "setStyleProperty"), true);
  assert.equal(e2eSpecs.some(s => s.exported === "setBoolAttribute"), true);
  const e2eBody = compiledE2e.replace(/import[^\n]+\n/g, "").replace(/export /g, "") + "; return { DynamicView };";
  const e2eFactory = new Function(...e2eSpecs.map(s => s.local), e2eBody);
  const { DynamicView } = e2eFactory(...e2eSpecs.map(s => exportMap[s.exported])) as {
    readonly DynamicView: (props: {
      readonly color: () => string | null | undefined;
      readonly token: () => string | null | undefined;
      readonly fill: () => string | null | undefined;
      readonly disabled: () => unknown;
    }) => Element;
  };
  const [color, setColor] = createSignal<string | null | undefined>("red");
  const [token, setToken] = createSignal<string | null | undefined>("1px");
  const [fill, setFill] = createSignal<string | null | undefined>("crimson");
  const [disabled, setDisabled] = createSignal<unknown>(true);
  const container = document.createElement("div");
  document.body.appendChild(container);
  let projection!: DomProjection;
  let rootDispose!: () => void;
  let svgEl!: SVGElement;
  createRoot(dispose => {
    rootDispose = dispose;
    projection = mountDomProjection({ document });
    const view = DynamicView({ color, token, fill, disabled });
    container.appendChild(view);
    svgEl = view.querySelector("#vector") as unknown as SVGElement;
    style(svgEl, { stroke: "black" });
  });
  const styled = container.querySelector("#styled") as HTMLElement;
  const toggle = container.querySelector("#toggle") as HTMLButtonElement;
  assert.equal(styled.style.getPropertyValue("color"), "red");
  assert.equal(styled.style.getPropertyValue("--x"), "1px");
  assert.equal(svgEl.style.getPropertyValue("fill"), "crimson");
  assert.equal(svgEl.style.getPropertyValue("stroke"), "black");
  assert.equal(toggle.hasAttribute("disabled"), true);
  assert.equal(toggle.getAttribute("disabled"), "");

  setColor("green");
  setToken("2px");
  setFill("navy");
  setDisabled(false);
  assert.equal(styled.style.getPropertyValue("color"), "green");
  assert.equal(styled.style.getPropertyValue("--x"), "2px");
  assert.equal(svgEl.style.getPropertyValue("fill"), "navy");
  assert.equal(toggle.hasAttribute("disabled"), false);

  setColor(null);
  setToken(null);
  setFill(null);
  setDisabled(1);
  assert.equal(styled.style.getPropertyValue("color"), "");
  assert.equal(styled.style.getPropertyValue("--x"), "");
  assert.equal(svgEl.style.getPropertyValue("fill"), "");
  assert.equal(toggle.hasAttribute("disabled"), true);
  assert.equal(toggle.getAttribute("disabled"), "");

  setColor("blue");
  setToken("3px");
  setDisabled(null);
  assert.equal(styled.style.getPropertyValue("color"), "blue");
  assert.equal(styled.style.getPropertyValue("--x"), "3px");
  assert.equal(toggle.hasAttribute("disabled"), false);

  setColor(undefined);
  setToken(undefined);
  setDisabled(true);
  assert.equal(styled.style.getPropertyValue("color"), "");
  assert.equal(styled.style.getPropertyValue("--x"), "");
  assert.equal(toggle.hasAttribute("disabled"), true);

  setDisabled(undefined);
  assert.equal(toggle.hasAttribute("disabled"), false);

  createRoot(d => {
    mountDomProjection({ document });
    setStyleProperty(svgEl, "stroke", null);
    setBoolAttribute(toggle, "hidden", true);
    assert.equal(svgEl.style.getPropertyValue("stroke"), "");
    assert.equal(toggle.getAttribute("hidden"), "");
    setBoolAttribute(toggle, "hidden", false);
    assert.equal(toggle.hasAttribute("hidden"), false);
    d();
  });

  rootDispose();
  container.remove();
  assert.equal(projection.nodes.size, 0);
  assert.equal(projection.handlers.size, 0);
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("compiler exhaustive JSX imports match @barineco/basalt-dom exports and dynamic style/bool attributes execute E2E");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const el = document.createElement("div");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  document.body.append(el, svg);
  let failStyleName: string | undefined;
  let failClassName: string | undefined;
  const [entries, setEntries] = createSignal<Record<string, unknown>>({
    "style:color": "red",
    "style:--gap": "4px",
    "class:active": true,
  });
  const [retryTick, setRetryTick] = createSignal(0);
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    let realBrowser = createBrowser(new Map(), new Map());
    const gatedBrowser = {
      apply(command: DomCommand) { return realBrowser.apply(command); },
      applySequence(commands: readonly DomCommand[]) {
        const appliedRecords: Array<{ readonly index: number; readonly command: DomCommand }> = [];
        for (let i = 0; i < commands.length; i += 1) {
          const cmd = commands[i];
          if ((cmd.tag === "SetStyleProperty" || cmd.tag === "RemoveStyle") && cmd.name === failStyleName) {
            return { applied: appliedRecords, unapplied: commands.slice(i + 1), failure: { tag: "DomFailure" as const, message: `style ${cmd.name} blocked`, failedCommand: cmd } };
          }
          if (cmd.tag === "ToggleClass" && cmd.name === failClassName) {
            return { applied: appliedRecords, unapplied: commands.slice(i + 1), failure: { tag: "DomFailure" as const, message: `class ${cmd.name} blocked`, failedCommand: cmd } };
          }
          const step = realBrowser.apply(cmd);
          if (step.tag === "Failed") return { applied: appliedRecords, unapplied: commands.slice(i + 1), failure: step.failure };
          appliedRecords.push({ index: i, command: cmd });
        }
        return { applied: appliedRecords, unapplied: [] };
      },
      cleanup(resource: DomResourceId) { realBrowser.cleanup(resource); },
    };
    projection = mountDomProjection({ document, browser: gatedBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    const dynamicProps = new Proxy<Record<string, unknown>>({}, {
      ownKeys() {
        retryTick();
        return Object.keys(entries());
      },
      getOwnPropertyDescriptor(_target, key) {
        const current = entries();
        if (typeof key === "string" && Object.prototype.hasOwnProperty.call(current, key)) {
          return { enumerable: true, configurable: true };
        }
        return undefined;
      },
      has(_target, key) {
        return typeof key === "string" && Object.prototype.hasOwnProperty.call(entries(), key);
      },
      get(_target, key) {
        return typeof key === "string" ? entries()[key] : undefined;
      },
    });
    spread(el, dynamicProps, false, true);
    spread(svg, { "style:fill": "teal", "class:icon": true }, true, true);
  });

  assert.equal(el.style.getPropertyValue("color"), "red");
  assert.equal(el.style.getPropertyValue("--gap"), "4px");
  assert.equal(el.classList.contains("active"), true);
  assert.equal(svg.style.getPropertyValue("fill"), "teal");
  assert.equal(svg.classList.contains("icon"), true);

  setEntries({ "style:color": "blue", "style:--gap": null, "class:active": false });
  assert.equal(el.style.getPropertyValue("color"), "blue");
  assert.equal(el.style.getPropertyValue("--gap"), "");
  assert.equal(el.classList.contains("active"), false);

  setEntries({ "style:color": undefined, "class:active": true });
  assert.equal(el.style.getPropertyValue("color"), "");
  assert.equal(el.classList.contains("active"), true);

  setEntries({ "style:color": "green", "class:active": true });
  assert.equal(el.style.getPropertyValue("color"), "green");

  failStyleName = "padding-top";
  setEntries({ "style:color": "purple", "style:padding-top": "6px", "class:active": true });
  assert.equal(drainEvaluationDiagnostics().some(f => f.tag === "SubscriberFailure"), true);
  assert.equal(el.style.getPropertyValue("color"), "purple");
  assert.equal(el.style.getPropertyValue("padding-top"), "");
  failStyleName = undefined;
  setEntries({ "style:color": "green", "style:padding-top": "6px", "class:active": true });
  assert.equal(el.style.getPropertyValue("color"), "green");
  assert.equal(el.style.getPropertyValue("padding-top"), "6px");

  failClassName = "ready";
  setEntries({ "style:color": "green", "style:padding-top": "6px", "class:active": false, "class:ready": true });
  assert.equal(drainEvaluationDiagnostics().some(f => f.tag === "SubscriberFailure"), true);
  assert.equal(el.classList.contains("active"), false);
  assert.equal(el.classList.contains("ready"), false);
  failClassName = undefined;
  setEntries({ "style:color": "green", "style:padding-top": "6px", "class:active": true, "class:ready": true });
  assert.equal(el.classList.contains("active"), true);
  assert.equal(el.classList.contains("ready"), true);

  failStyleName = "color";
  setEntries({});
  assert.equal(drainEvaluationDiagnostics().some(f => f.tag === "SubscriberFailure"), true);
  assert.equal(el.style.getPropertyValue("color"), "green");
  failStyleName = undefined;
  failClassName = "active";
  setRetryTick(1);
  assert.equal(drainEvaluationDiagnostics().some(f => f.tag === "SubscriberFailure"), true);
  assert.equal(el.style.getPropertyValue("color"), "");
  assert.equal(el.classList.contains("active"), true);
  assert.equal(el.style.getPropertyValue("padding-top"), "6px");
  failClassName = undefined;
  setRetryTick(2);
  assert.equal(el.style.getPropertyValue("padding-top"), "");
  assert.equal(el.classList.contains("active"), false);
  assert.equal(el.classList.contains("ready"), false);

  rootDispose();
  createRoot(svgDispose => {
    const svgCommands: DomCommand[] = [];
    const recordingProj = mountDomProjection({
      document,
      browser: {
        apply: command => {
          svgCommands.push(command);
          return createBrowser(recordingProj.nodes, recordingProj.handlers).apply(command);
        },
        applySequence: commands => {
          svgCommands.push(...commands);
          return createBrowser(recordingProj.nodes, recordingProj.handlers).applySequence(commands);
        },
        cleanup: () => undefined,
      },
    });
    const svgEl = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    spread(svgEl, { class: "icon" }, true, true);
    assert.equal(svgEl.getAttribute("class"), "icon");
    assert.equal(svgCommands.some(cmd => cmd.tag === "SetClassName"), false);
    assert.equal(svgCommands.some(cmd => cmd.tag === "SetAttribute" && cmd.name === "class" && cmd.value === "icon"), true);
    svgDispose();
    assert.equal(recordingProj.nodes.size, 0);
  });
  el.remove();
  svg.remove();
  assert.equal(projection.nodes.size, 0);
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("spread handles style: and class: set, update, delete, SVG, and partial failure recovery");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const host = document.createElement("div");
  const other = document.createElement("div");
  document.body.append(host, other);
  const a = document.createElement("span");
  const b = document.createElement("em");
  const removedReactive: Array<Node | undefined> = [];
  let checkedReactiveBeforeExit = false;
  let projection!: DomProjection;
  createRoot(disposeOuter => {
    let realBrowser = createBrowser(new Map(), new Map());
    let trigger = false;
    const rollbackBrowser = {
      apply(command: DomCommand) { return realBrowser.apply(command); },
      applySequence(commands: readonly DomCommand[]) {
        for (const cmd of commands) {
          if (cmd.tag === "RemoveNode") removedReactive.push(projection.nodes.get(cmd.resource));
        }
        const res = realBrowser.applySequence(commands);
        if (trigger && commands.some(cmd => cmd.tag === "InsertNode")) {
          trigger = false;
          disposeOuter();
          other.appendChild(a);
        }
        return res;
      },
      cleanup(resource: DomResourceId) { realBrowser.cleanup(resource); },
    };
    projection = mountDomProjection({ document, browser: rollbackBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    createEffect(() => {
      const [currentNode, setCurrentNode] = createSignal<Node>(a);
      insert(host, () => currentNode());
      assert.equal(host.contains(a), true);
      trigger = true;
      setCurrentNode(b);
      assert.equal(host.contains(b), false);
      assert.equal(other.contains(a), true);
      assert.equal(removedReactive.filter(n => n === a).length, 1);
      checkedReactiveBeforeExit = true;
    });
  });
  assert.equal(checkedReactiveBeforeExit, true);
  assert.equal(other.contains(a), true, "deferred onCleanup must not remove moved node a from other parent");
  assert.equal(host.childNodes.length, 0);
  assert.equal(removedReactive.filter(n => n === a).length, 1, "RemoveNode(a) must not be emitted twice");
  assert.equal(removedReactive.filter(n => n === b).length, 1);
  assert.equal(projection.nodes.size, 0);

  const a2 = document.createElement("span");
  const b2 = document.createElement("em");
  host.appendChild(a2);
  const removedDirect: Array<Node | undefined> = [];
  let directReturn: unknown = "sentinel";
  createRoot(disposeOuter => {
    let realBrowser = createBrowser(new Map(), new Map());
    let trigger = true;
    const rollbackBrowser = {
      apply(command: DomCommand) { return realBrowser.apply(command); },
      applySequence(commands: readonly DomCommand[]) {
        for (const cmd of commands) {
          if (cmd.tag === "RemoveNode") removedDirect.push(projection.nodes.get(cmd.resource));
        }
        const res = realBrowser.applySequence(commands);
        if (trigger && commands.some(cmd => cmd.tag === "InsertNode")) {
          trigger = false;
          disposeOuter();
          other.appendChild(a2);
        }
        return res;
      },
      cleanup(resource: DomResourceId) { realBrowser.cleanup(resource); },
    };
    projection = mountDomProjection({ document, browser: rollbackBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    createEffect(() => {
      directReturn = insert(host, b2, undefined, a2);
      assert.equal(directReturn, undefined, "insert must return undefined when ancestor disposes mid-applySequence");
      assert.equal(other.contains(a2), true);
      assert.equal(host.contains(b2), false);
    });
  });
  assert.equal(directReturn, undefined);
  assert.equal(other.contains(a2), true);
  assert.equal(host.childNodes.length, 0);
  assert.equal(removedDirect.filter(n => n === a2).length, 1);
  assert.equal(removedDirect.filter(n => n === b2).length, 1);
  assert.equal(projection.nodes.size, 0);

  host.remove();
  other.remove();
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  ok("insert ancestor disposal rollback skips duplicate RemoveNode on moved node and returns undefined");
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const a = document.createElement("span");
  const b = document.createElement("span");
  const c = document.createElement("span");
  const firstRemoveErr = new Error("sync remove boom 1");
  const secondRemoveErr = new Error("sync remove boom 2");
  const attemptedRemoveNodes: Array<Node | undefined> = [];
  let projection!: DomProjection;
  let rootDispose!: () => void;
  createRoot(dispose => {
    rootDispose = dispose;
    let realBrowser = createBrowser(new Map(), new Map());
    const throwingBrowser = {
      apply(command: DomCommand) { return realBrowser.apply(command); },
      applySequence(commands: readonly DomCommand[]) {
        for (const cmd of commands) {
          if (cmd.tag === "RemoveNode") {
            const target = projection.nodes.get(cmd.resource);
            attemptedRemoveNodes.push(target);
            if (target === a) throw firstRemoveErr;
            if (target === b) throw secondRemoveErr;
          }
        }
        return realBrowser.applySequence(commands);
      },
      cleanup(resource: DomResourceId) { realBrowser.cleanup(resource); },
    };
    projection = mountDomProjection({ document, browser: throwingBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    insert(host, [a, b, c]);
  });
  rootDispose();
  assert.deepEqual(attemptedRemoveNodes, [a, b, c], "synchronous throw in removeAndRelease must still attempt all remaining nodes");
  assert.equal(host.contains(c), false);
  assert.equal(projection.nodes.size, 0, "removeAndRelease finally must release all retained nodes after throw");
  const removeThrowDiagnostics = drainLifecycleDiagnostics();
  assert.equal(removeThrowDiagnostics.length, 1);
  assert.equal(removeThrowDiagnostics[0].tag, "CleanupFailure");
  if (removeThrowDiagnostics[0].tag === "CleanupFailure") {
    assert.equal(removeThrowDiagnostics[0].error, firstRemoveErr);
  }
  a.remove();
  b.remove();

  createRoot(dispose => {
    rootDispose = dispose;
    let realBrowser = createBrowser(new Map(), new Map());
    const failingRemoveBrowser = {
      apply(command: DomCommand) { return realBrowser.apply(command); },
      applySequence(commands: readonly DomCommand[]) {
        const cmd = commands[0];
        if (cmd?.tag === "RemoveNode" && projection.nodes.get(cmd.resource) === a) {
          return { applied: [], unapplied: [], failure: { tag: "DomFailure" as const, message: "remove a failed", failedCommand: cmd } };
        }
        return realBrowser.applySequence(commands);
      },
      cleanup(resource: DomResourceId) { realBrowser.cleanup(resource); },
    };
    projection = mountDomProjection({ document, browser: failingRemoveBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    insert(host, [a, b, c]);
  });
  rootDispose();
  assert.equal(host.contains(b), false);
  assert.equal(host.contains(c), false);
  assert.equal(projection.nodes.size, 0);
  const removeFailDiagnostics = drainLifecycleDiagnostics();
  assert.equal(removeFailDiagnostics.length, 1);
  assert.equal(removeFailDiagnostics[0].tag, "CleanupFailure");
  if (removeFailDiagnostics[0].tag === "CleanupFailure") {
    assert.ok(removeFailDiagnostics[0].error instanceof DomProjectionError);
    assert.equal(removeFailDiagnostics[0].error.failure.tag, "DomFailure");
    if (removeFailDiagnostics[0].error.failure.tag === "DomFailure") {
      assert.equal(removeFailDiagnostics[0].error.failure.message, "remove a failed");
    }
  }
  a.remove();

  const btn = document.createElement("button");
  host.appendChild(btn);
  const firstUnlistenErr = new Error("sync unlisten boom 1");
  const secondUnlistenErr = new Error("sync unlisten boom 2");
  const attemptedUnlistens: string[] = [];
  const firedAfter: string[] = [];
  createRoot(dispose => {
    rootDispose = dispose;
    let realBrowser = createBrowser(new Map(), new Map());
    const throwingBrowser = {
      apply(command: DomCommand) { return realBrowser.apply(command); },
      applySequence(commands: readonly DomCommand[]) {
        for (const cmd of commands) {
          if (cmd.tag === "Unlisten") {
            attemptedUnlistens.push(cmd.name);
            if (cmd.name === "ev-a") throw firstUnlistenErr;
            if (cmd.name === "ev-b") throw secondUnlistenErr;
          }
        }
        return realBrowser.applySequence(commands);
      },
      cleanup(resource: DomResourceId) { realBrowser.cleanup(resource); },
    };
    projection = mountDomProjection({ document, browser: throwingBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    spread(btn, {
      "on:ev-a": () => { firedAfter.push("a"); },
      "on:ev-b": () => { firedAfter.push("b"); },
      "on:ev-c": () => { firedAfter.push("c"); },
    }, false, true);
  });
  rootDispose();
  assert.deepEqual(attemptedUnlistens, ["ev-a", "ev-b", "ev-c"], "synchronous throw in unlistenIndividually must still attempt all listeners");
  btn.dispatchEvent(new window.Event("ev-c"));
  assert.deepEqual(firedAfter, []);
  assert.equal(projection.nodes.size, 0);
  assert.equal(projection.handlers.size, 0);
  const unlistenThrowDiagnostics = drainLifecycleDiagnostics();
  assert.equal(unlistenThrowDiagnostics.length, 1);
  assert.equal(unlistenThrowDiagnostics[0].tag, "CleanupFailure");
  if (unlistenThrowDiagnostics[0].tag === "CleanupFailure") {
    assert.equal(unlistenThrowDiagnostics[0].error, firstUnlistenErr);
  }

  createRoot(dispose => {
    rootDispose = dispose;
    let realBrowser = createBrowser(new Map(), new Map());
    const unlistenFailBrowser = {
      apply(command: DomCommand) { return realBrowser.apply(command); },
      applySequence(commands: readonly DomCommand[]) {
        const cmd = commands[0];
        if (cmd?.tag === "Unlisten") {
          return { applied: [], unapplied: [], failure: { tag: "DomFailure" as const, message: "direct unlisten failed", failedCommand: cmd } };
        }
        return realBrowser.applySequence(commands);
      },
      cleanup(resource: DomResourceId) { realBrowser.cleanup(resource); },
    };
    projection = mountDomProjection({ document, browser: unlistenFailBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    addEventListener(btn, "direct-fail", () => undefined);
  });
  rootDispose();
  assert.equal(projection.nodes.size, 0);
  assert.equal(projection.handlers.size, 0);
  const directFailDiagnostics = drainLifecycleDiagnostics();
  assert.equal(directFailDiagnostics.length, 1);
  assert.equal(directFailDiagnostics[0].tag, "CleanupFailure");
  if (directFailDiagnostics[0].tag === "CleanupFailure") {
    assert.ok(directFailDiagnostics[0].error instanceof DomProjectionError);
    assert.equal(directFailDiagnostics[0].error.failure.tag, "DomFailure");
  }

  createRoot(dispose => {
    rootDispose = dispose;
    let realBrowser = createBrowser(new Map(), new Map());
    const externallyRemovedUnlistenBrowser = {
      apply(command: DomCommand) { return realBrowser.apply(command); },
      applySequence(commands: readonly DomCommand[]) {
        const cmd = commands[0];
        if (cmd?.tag === "Unlisten") {
          return { applied: [], unapplied: [], failure: { tag: "DomNodeExternallyRemoved" as const, resource: cmd.resource, detail: "gone", failedCommand: cmd } };
        }
        return realBrowser.applySequence(commands);
      },
      cleanup(resource: DomResourceId) { realBrowser.cleanup(resource); },
    };
    projection = mountDomProjection({ document, browser: externallyRemovedUnlistenBrowser });
    realBrowser = createBrowser(projection.nodes, projection.handlers);
    addEventListener(btn, "direct-gone", () => undefined);
  });
  rootDispose();
  assert.equal(projection.nodes.size, 0);
  assert.equal(projection.handlers.size, 0);
  assert.deepEqual(drainLifecycleDiagnostics(), []);

  host.remove();
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  ok("removeAndRelease, unlistenIndividually, and addEventListener cleanup exhaust all entries, release resources, and report first error");
}

console.log(`dom browser: ${passed} witness cases passed`);

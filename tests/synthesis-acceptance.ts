import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  acquireReadSet,
  cancelReactiveRequest,
  createEffect,
  createPermissionGraph,
  createRoot,
  createSignal,
  createStoreSignal,
  declareComputationPlaces,
  drainDeliveryDiagnostics,
  drainLifecycleDiagnostics,
  drainRequestResults,
  empty,
  onCleanup,
  startReactiveRequest,
  submitReactiveRequest,
  verifyOrderEquivalence,
  type AsyncRequest,
  type AsyncRequestAdapter,
  type AsyncRequestCompletionReceiver,
  type PermissionGraph,
  type RequestIdentity,
  type StoreSignal,
  type StoreSnapshot,
} from "@barineco/basalt-reactive";
import {
  addEventListener,
  createDomResourceId,
  insert,
  mountDomProjection,
  setAttribute,
  type DomProjection,
} from "@barineco/basalt-dom";
import {
  applyStore,
  coherent,
  commandOf,
  observe,
  reconcile,
  snapshotStore,
  storeEntries,
  withBasis,
  worldOfStore,
  type AdapterResult,
  type AdapterSignal,
  type Command,
  type CostSelection,
  type MeaningPermission,
  type Observation,
  type RequestInput,
  type ResourceBudget,
  type ResourceId,
  type Store,
} from "necoherence";

const dom = new JSDOM("");
const window = dom.window;
(globalThis as Record<string, unknown>).document = window.document;
(globalThis as Record<string, unknown>).Node = window.Node;
(globalThis as Record<string, unknown>).HTMLElement = window.HTMLElement;
(globalThis as Record<string, unknown>).Event = window.Event;
const document = window.document;

let passed = 0;
const ok = (name: string): void => { passed += 1; console.log(`ok ${passed} - ${name}`); };

const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

type Op =
  | { readonly tag: "setSignal"; readonly index: number; readonly value: bigint }
  | { readonly tag: "storeWrite"; readonly value: bigint }
  | { readonly tag: "storeWriteUnknown"; readonly value: bigint }
  | { readonly tag: "storeWriteStale"; readonly value: bigint }
  | { readonly tag: "issueRequest"; readonly slot: number; readonly revision: bigint }
  | { readonly tag: "completeRequest"; readonly slot: number }
  | { readonly tag: "completeRequestFail"; readonly slot: number }
  | { readonly tag: "cancelRequest"; readonly slot: number }
  | { readonly tag: "createChild"; readonly slot: number }
  | { readonly tag: "disposeOwner"; readonly slot: number }
  | { readonly tag: "domInsert" }
  | { readonly tag: "domAttr"; readonly value: string }
  | { readonly tag: "domListen" };

const generateHistory = (seed: number, length: number): readonly Op[] => {
  const rand = mulberry32(seed);
  const ops: Op[] = [];
  let revision = 1n;
  for (let i = 0; i < length; i += 1) {
    const pick = Math.floor(rand() * 13);
    switch (pick) {
      case 0: case 1: ops.push({ tag: "setSignal", index: Math.floor(rand() * 3), value: BigInt(Math.floor(rand() * 100)) }); break;
      case 2: case 3: ops.push({ tag: "storeWrite", value: BigInt(Math.floor(rand() * 100)) }); break;
      case 4: ops.push({ tag: "storeWriteUnknown", value: BigInt(Math.floor(rand() * 100)) }); break;
      case 5: ops.push({ tag: "storeWriteStale", value: BigInt(Math.floor(rand() * 100)) }); break;
      case 6: ops.push({ tag: "issueRequest", slot: Math.floor(rand() * 3), revision: revision++ }); break;
      case 7: ops.push({ tag: "completeRequest", slot: Math.floor(rand() * 3) }); break;
      case 8: ops.push({ tag: "completeRequestFail", slot: Math.floor(rand() * 3) }); break;
      case 9: ops.push({ tag: "cancelRequest", slot: Math.floor(rand() * 3) }); break;
      case 10: ops.push(rand() < 0.5 ? { tag: "createChild", slot: Math.floor(rand() * 3) } : { tag: "disposeOwner", slot: Math.floor(rand() * 3) }); break;
      case 11: ops.push(rand() < 0.6 ? { tag: "domInsert" } : { tag: "domAttr", value: `v${Math.floor(rand() * 10)}` }); break;
      default: ops.push({ tag: "domListen" }); break;
    }
  }
  return Object.freeze(ops);
};

{
  const a = generateHistory(11, 32);
  const b = generateHistory(11, 32);
  const c = generateHistory(12, 32);
  assert.deepEqual(a, b, "same seed must produce an identical history");
  assert.notDeepEqual(a, c, "different seeds must produce different histories");
  assert.ok(new Set(a.map(o => o.tag)).size >= 4, "histories span multiple op kinds");
  ok("seed, history length, and operation alphabet are explicit and deterministic");
}

const resA: ResourceId = Object.freeze({ kind: "test", name: "synth-value" });
const resB: ResourceId = Object.freeze({ kind: "test", name: "synth-basis" });
const resGhost: ResourceId = Object.freeze({ kind: "test", name: "synth-ghost" });
const readSetResources = [resA, resB] as const;
const budget: ResourceBudget = Object.freeze({
  pendingMaximum: { resource: "pending", maximum: 16n },
  inFlightMaximum: { resource: "in-flight", maximum: 16n },
  concurrentMaximum: { resource: "concurrent", maximum: 16n },
});
const identity = (revision: bigint): RequestIdentity => Object.freeze({ kind: "synth", provenance: "synthesis", revision });
const permission = (id: RequestIdentity): MeaningPermission => Object.freeze({ tag: "permitted", identity: id, evidence: [] });
const requestInput = (id: RequestIdentity): RequestInput => Object.freeze({
  identity: id,
  footprint: { reads: [], writes: ["test:synth-value"], effectClass: "Pure" as const },
  demand: { pending: 1n, inFlight: 1n, concurrent: 1n },
  permission: permission(id),
});
const selection = (id: RequestIdentity): CostSelection => Object.freeze({
  tag: "executeNow", identity: id,
  evidence: { identifier: "synth", digest: "synth", artifactPath: "synth" },
  cost: 0n,
});
const baseStore = (): Store<bigint> => {
  const admission = snapshotStore<bigint>([[resA, { value: 0n }, 0n], [resB, { value: 0n }, 0n]]);
  if (admission.tag !== "Accepted") throw new Error("fixture store must be admitted");
  return admission.value;
};
const obsOf = (store: Store<bigint>): Observation<bigint> => {
  const found = observe(store, resA);
  if (found.tag !== "Found") throw new Error("store must contain resA");
  return Object.freeze({ payload: found.payload, basis: Object.freeze({ resource: resA, revision: found.revision }), observedAt: 0n });
};

interface RequestSlot {
  readonly request: AsyncRequest<bigint, bigint>;
  readonly identity: RequestIdentity;
  readonly handle: string;
  readonly storeAtIssue: Store<bigint>;
  readonly fire: (observed: AdapterResult<AdapterSignal<bigint>, never>) => void;
  readonly ownerDispose: () => void;
  ownerAlive: boolean;
  terminal: boolean;
}

interface Env {
  readonly signals: [() => bigint, (v: bigint) => bigint][];
  readonly store: StoreSignal<Store<bigint>>;
  refStore: Store<bigint>;
  readonly staleObservation: Observation<bigint>;
  readonly host: HTMLElement;
  readonly attrTarget: HTMLElement;
  readonly listenTarget: HTMLElement;
  readonly owners: Map<number, () => void>;
  readonly effectRuns: Map<number, number>;
  readonly requests: Map<number, RequestSlot>;
  readonly deliveries: { slot: number; tag: string }[];
  readonly listenCount: { count: number };
  readonly expected: {
    readonly signals: Map<number, bigint>;
    readonly deliveries: { slot: number; tag: string }[];
    readonly effectRuns: Map<number, number>;
    readonly effectAlive: Map<number, boolean>;
    domInserts: number;
    attrValue?: string;
    listenCount: number;
  };
}

const setupEnv = (): Env => {
  const signals: [() => bigint, (v: bigint) => bigint][] = [];
  for (let i = 0; i < 3; i += 1) {
    const [get, set] = createSignal(0n);
    signals.push([get, (v: bigint) => { set(v); return v; }]);
  }
  const store = createStoreSignal(baseStore());
  const host = document.createElement("div");
  const attrTarget = document.createElement("span");
  const listenTarget = document.createElement("button");
  host.append(attrTarget, listenTarget);
  document.body.appendChild(host);
  const listenCount = { count: 0 };
  createRoot(() => {
    mountDomProjection({ document });
    addEventListener(listenTarget, "ping", () => { listenCount.count += 1; });
  });
  return {
    signals, store, refStore: baseStore(), staleObservation: obsOf(store[0]()),
    host, attrTarget, listenTarget,
    owners: new Map(), effectRuns: new Map(), requests: new Map(),
    deliveries: [], listenCount,
    expected: {
      signals: new Map(), deliveries: [], effectRuns: new Map(), effectAlive: new Map(),
      domInserts: 0, listenCount: 0,
    },
  };
};

const applyBoth = (env: Env, observation: Observation<bigint>, value: bigint): void => {
  const impl = applyStore(env.store[0](), commandOf(observation, value));
  const ref = applyStore(env.refStore, commandOf(observation, value));
  assert.equal(impl.tag, ref.tag, `store outcome tags must agree (impl=${impl.tag} ref=${ref.tag})`);
  if (impl.tag === "Applied" && ref.tag === "Applied") {
    env.store[1](impl.value[1]);
    env.refStore = ref.value[1];
    const a = observe(env.store[0](), resA);
    const b = observe(env.refStore, resA);
    if (a.tag === "Found" && b.tag === "Found") assert.equal(a.payload, b.payload, "impl and reference store payloads must agree");
  }
};

const issueRequest = (env: Env, slot: number, revision: bigint): void => {
  const found = observe(env.store[0](), resA);
  if (found.tag !== "Found") throw new Error("store must contain resA");
  const acquisition = acquireReadSet<bigint>(env.store[0](), readSetResources);
  if (acquisition.tag !== "Applied") throw new Error("read set must be acquired");
  const id = identity(revision);
  const handle = `h-${revision}`;
  let stored: AsyncRequestCompletionReceiver<bigint> | undefined;
  const adapter: AsyncRequestAdapter<bigint> = {
    issue(command, receiveCompletion) {
      stored = receiveCompletion;
      return Object.freeze({ tag: "appliedSignal" as const, signal: { tag: "started" as const, identity: command.identity, handle: { value: handle } } });
    },
    cancel(command) {
      return Object.freeze({ tag: "appliedSignal" as const, signal: { tag: "cancelledAtAdapter" as const, identity: command.identity, handle: command.handle } });
    },
  };
  const request: AsyncRequest<bigint, bigint> = {
    lifecycle: createSignal(empty("LatestWins", budget)),
    store: env.store,
    observation: { payload: found.payload, basis: { resource: resA, revision: found.revision }, observedAt: 0n },
    readSetResources,
    readSetAcquisition: acquisition.value,
    mapCompletion: (_observation, signal, readSet) => {
      if (signal.tag === "completed" && signal.value < 0n) throw new Error("mapper failure requested by history");
      return { tag: "Applied", value: { basis: readSet.observations[0].basis, intent: signal.tag === "completed" ? signal.value : 0n } };
    },
    receiver: result => { env.deliveries.push({ slot, tag: result.outcome.tag }); },
    adapter,
  };
  let ownerDispose!: () => void;
  createRoot(dispose => {
    ownerDispose = dispose;
    const submitted = submitReactiveRequest(request, requestInput(id));
    if (submitted.tag !== "accepted") throw new Error("submission must be accepted");
    const started = startReactiveRequest(request, { accepted: submitted.accepted, selection: selection(id) });
    if (started.tag !== "publishing") throw new Error("request must start publishing");
  });
  env.requests.set(slot, { request, identity: id, handle, storeAtIssue: env.store[0](), fire: observed => stored?.(observed), ownerDispose, ownerAlive: true, terminal: false });
};

const resyncRef = (env: Env): void => { env.refStore = env.store[0](); };

const completed = (slot: RequestSlot, value: bigint): AdapterResult<AdapterSignal<bigint>, never> =>
  Object.freeze({ tag: "appliedSignal" as const, signal: { tag: "completed" as const, identity: slot.identity, handle: { value: slot.handle }, value } });

const SEEDS = [11, 29, 47];
for (const seed of SEEDS) {
  const env = setupEnv();
  const history = generateHistory(seed, 64);
  for (const op of history) {
    switch (op.tag) {
      case "setSignal": {
        env.signals[op.index][1](op.value);
        env.expected.signals.set(op.index, op.value);
        if (op.index === 0) {
          for (const [slot, alive] of env.expected.effectAlive) {
            if (alive) env.expected.effectRuns.set(slot, (env.expected.effectRuns.get(slot) ?? 0) + 1);
          }
        }
        break;
      }
      case "storeWrite": applyBoth(env, obsOf(env.store[0]()), op.value); break;
      case "storeWriteUnknown": {
        const ghostObs: Observation<bigint> = Object.freeze({
          payload: 0n,
          basis: Object.freeze({ resource: resGhost, revision: Object.freeze({ value: 0n }) }),
          observedAt: 0n,
        });
        applyBoth(env, ghostObs, op.value);
        break;
      }
      case "storeWriteStale": applyBoth(env, env.staleObservation, op.value); break;
      case "issueRequest": {
        const existing = env.requests.get(op.slot);
        if (existing) { existing.ownerAlive = false; existing.ownerDispose(); }
        issueRequest(env, op.slot, op.revision);
        break;
      }
      case "completeRequest": {
        const slot = env.requests.get(op.slot);
        if (!slot) break;
        const staleReadSet = env.store[0]() !== slot.storeAtIssue;
        slot.fire(completed(slot, BigInt(op.slot + 1)));
        if (slot.ownerAlive) {
          const tag = slot.terminal ? "failed" : staleReadSet ? "readSetAdoptionFailure" : "applied";
          env.expected.deliveries.push({ slot: op.slot, tag });
        }
        slot.terminal = true;
        resyncRef(env);
        break;
      }
      case "completeRequestFail": {
        const slot = env.requests.get(op.slot);
        if (!slot) break;
        slot.fire(completed(slot, -1n));
        if (slot.ownerAlive) env.expected.deliveries.push({ slot: op.slot, tag: slot.terminal ? "failed" : "mapperFailure" });
        slot.terminal = true;
        resyncRef(env);
        break;
      }
      case "cancelRequest": {
        const slot = env.requests.get(op.slot);
        if (!slot) break;
        cancelReactiveRequest(slot.request, { identity: slot.identity });
        if (slot.ownerAlive) env.expected.deliveries.push({ slot: op.slot, tag: slot.terminal ? "rejected" : "cancelled" });
        slot.terminal = true;
        resyncRef(env);
        break;
      }
      case "createChild": {
        const prior = env.owners.get(op.slot);
        if (prior) { prior(); env.expected.effectAlive.set(op.slot, false); }
        createRoot(dispose => {
          env.owners.set(op.slot, dispose);
          env.effectRuns.set(op.slot, 0);
          createEffect(() => { env.signals[0][0](); env.effectRuns.set(op.slot, (env.effectRuns.get(op.slot) ?? 0) + 1); });
        });
        env.expected.effectAlive.set(op.slot, true);
        env.expected.effectRuns.set(op.slot, 1);
        break;
      }
      case "disposeOwner": {
        const dispose = env.owners.get(op.slot);
        if (dispose) { dispose(); env.owners.delete(op.slot); env.expected.effectAlive.set(op.slot, false); }
        const slot = env.requests.get(op.slot);
        if (slot) { slot.ownerAlive = false; slot.ownerDispose(); }
        break;
      }
      case "domInsert":
        createRoot(() => { mountDomProjection({ document }); insert(env.host, document.createElement("b")); });
        env.expected.domInserts += 1;
        break;
      case "domAttr":
        createRoot(() => { mountDomProjection({ document }); setAttribute(env.attrTarget, "data-synth", op.value); });
        env.expected.attrValue = op.value;
        break;
      case "domListen": env.listenTarget.dispatchEvent(new window.Event("ping")); env.expected.listenCount += 1; break;
    }
  }

  for (let i = 0; i < 3; i += 1) {
    assert.equal(env.signals[i][0](), env.expected.signals.get(i) ?? 0n, `seed ${seed} signal ${i}`);
  }
  const implEntry = observe(env.store[0](), resA);
  const refEntry = observe(env.refStore, resA);
  if (implEntry.tag === "Found" && refEntry.tag === "Found") assert.equal(implEntry.payload, refEntry.payload, `seed ${seed} store payload`);
  assert.ok(coherent(reconcile([withBasis(obsOf(env.store[0]()).basis)], worldOfStore(env.store[0]()), 0n)), `seed ${seed} impl store coherent`);
  assert.deepEqual(env.deliveries, env.expected.deliveries, `seed ${seed} deliveries`);
  for (const [slot, expectedRuns] of env.expected.effectRuns) {
    assert.equal(env.effectRuns.get(slot) ?? 0, expectedRuns, `seed ${seed} effect runs slot ${slot}`);
  }
  assert.equal(env.host.querySelectorAll("b").length, env.expected.domInserts, `seed ${seed} dom inserts`);
  if (env.expected.attrValue !== undefined) assert.equal(env.attrTarget.getAttribute("data-synth"), env.expected.attrValue, `seed ${seed} attr`);
  assert.equal(env.listenCount.count, env.expected.listenCount, `seed ${seed} managed listener fires`);
  ok(`seed=${seed} generated history exercises values, owners, async requests, DOM, and failure transitions`);
}

{
  drainRequestResults();
  const env = setupEnv();
  let runs = 0;
  createRoot(() => { createEffect(() => { env.signals[0][0](); runs += 1; }); });
  env.signals[0][1](1n);
  assert.equal(runs, 2, "separate root effect re-evaluates before request issuance in its own root");
  issueRequest(env, 0, 5000n);
  const slot = env.requests.get(0)!;
  applyBoth(env, obsOf(env.store[0]()), 7n);
  slot.ownerAlive = false;
  slot.ownerDispose();
  slot.fire(completed(slot, 9n));
  assert.equal(env.deliveries.length, 0, "stopped owner must not receive delivery");
  assert.ok(drainRequestResults().length > 0, "the late completion is retained, not dropped");
  ok("late completion after request owner disposal is not delivered and is retained");
}

{
  drainLifecycleDiagnostics();
  const [flag, setFlag] = createSignal(true);
  const order: string[] = [];
  let runs = 0;
  let dispose!: () => void;
  createRoot(d => {
    dispose = d;
    createEffect(() => { flag(); runs += 1; });
    onCleanup(() => { order.push("c1"); });
    onCleanup(() => { order.push("c2"); throw new Error("cleanup boom"); });
  });
  setFlag(false);
  assert.equal(runs, 2, "signal update re-evaluates the effect");
  dispose();
  assert.deepEqual(order, ["c2", "c1"], "a throwing cleanup must not prevent remaining releases (LIFO)");
  assert.ok(drainLifecycleDiagnostics().some(f => f.tag === "CleanupFailure"), "cleanup failure is retained");
  setFlag(true);
  assert.equal(runs, 2, "disposed effect does not re-run on signal update");
  ok("remaining root cleanups finish in LIFO order and CleanupFailure is retained when a cleanup throws");
}

{
  const env = setupEnv();
  issueRequest(env, 1, 6000n);
  const slot = env.requests.get(1)!;
  assert.equal(submitReactiveRequest(slot.request, requestInput(slot.identity)).tag, "submitRejected");
  assert.equal(cancelReactiveRequest(slot.request, { identity: slot.identity }).tag, "cancelled");
  assert.equal(env.deliveries.at(-1)?.tag, "cancelled");
  slot.fire(completed(slot, 3n));
  assert.equal(env.deliveries.at(-1)?.tag, "failed", "completion after cancel is delivered as closed failure");
  ok("duplicate submission is rejected and late completion after cancellation is delivered as a closed failure");
}

{
  const host = document.createElement("div");
  document.body.appendChild(host);
  let projection!: DomProjection;
  createRoot(() => { projection = mountDomProjection({ document }); });
  const node = document.createElement("b");
  host.appendChild(node);
  const id = createDomResourceId("external-remove-node");
  projection.nodes.set(id, node);
  projection.nodeIds.set(node, id);
  node.remove();
  const result = projection.browser.applySequence([{ tag: "RemoveNode", resource: id }]);
  assert.equal(result.failure?.tag, "DomNodeExternallyRemoved");
  ok("external removal of a manually registered projected node is classified as DomNodeExternallyRemoved");
}

{
  const semantics = Object.freeze({ identifier: "reactive-order-permission", revision: "synthesis-tests" });
  const resV = Object.freeze({ kind: "test", name: "permission-value" });
  const resO = Object.freeze({ kind: "test", name: "permission-other" });
  const declare = (g: PermissionGraph, id: string, writes: readonly string[], effectClass: "Pure" | "OrderedEffect" = "Pure"): PermissionGraph => {
    const result = declareComputationPlaces({ graph: g, declaration: Object.freeze({ computationId: id, readPlaces: new Set<string>(), writePlaces: new Set(writes), effectClass }) });
    if (result.tag !== "Applied") throw new Error("declaration must apply");
    return result.value;
  };
  let graph = declare(createPermissionGraph(semantics), "permission-left", ["test:permission-value"]);
  graph = declare(graph, "permission-right", ["test:permission-other"]);
  const admission = snapshotStore<bigint>([[resV, { value: 0n }, 0n], [resO, { value: 0n }, 0n]]);
  if (admission.tag !== "Accepted") throw new Error("fixture must be admitted");
  const snap: StoreSnapshot<bigint> = Object.freeze({ stores: new Map([["test:permission-value", admission.value], ["test:permission-other", admission.value]]) });
  const cmd = (resource: ResourceId, intent: bigint): Command<bigint> => Object.freeze({ intent, basis: Object.freeze({ resource, revision: Object.freeze({ value: 0n }) }) });
  const project = (s: StoreSnapshot<bigint>) => {
    let total = 0n;
    for (const store of s.stores.values()) for (const entry of storeEntries(store)) total += entry.payload as bigint;
    return { tag: "Applied" as const, value: total };
  };
  const equivalent = verifyOrderEquivalence({
    graph,
    commands: { left: { computationId: "permission-left", command: cmd(resV, 1n) }, right: { computationId: "permission-right", command: cmd(resO, 2n) } },
    storeSnapshot: snap,
    project,
  });
  assert.equal(equivalent.tag, "Applied", "declared commutable pair is equivalent in both orders");
  graph = declare(graph, "permission-effect", ["test:permission-other"], "OrderedEffect");
  const repeated = verifyOrderEquivalence({
    graph,
    commands: { left: { computationId: "permission-left", command: cmd(resV, 1n) }, right: { computationId: "permission-effect", command: cmd(resO, 2n) } },
    storeSnapshot: snap,
    project,
  });
  assert.equal(repeated.tag, "Rejected");
  if (repeated.tag === "Rejected") assert.equal(repeated.reason.tag, "EffectNotRepeatable");
  ok("declared commuting write pair is equivalent in both orders and OrderedEffect cannot repeat");
}

drainDeliveryDiagnostics();
drainRequestResults();

console.log(`synthesis acceptance: ${passed} cases passed`);

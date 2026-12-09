import assert from "node:assert/strict";
import {
  acquireReadSet,
  cancelReactiveRequest,
  completeReactiveRequest,
  createEffect,
  createRoot,
  createSignal,
  createStoreSignal,
  drainDeliveryDiagnostics,
  drainRequestResults,
  empty,
  startReactiveRequest,
  submitReactiveRequest,
  type AsyncRequest,
  type AsyncRequestAdapter,
  type AsyncRequestCompletionReceiver,
  type ReadSetAcquisition,
  type RequestIdentity,
  type TerminalRequestResult,
} from "@barineco/basalt-reactive";
import { createBrowserRequestAdapter } from "@barineco/basalt-dom";
import { observe, snapshotStore, type AdapterFailure, type AdapterResult, type AdapterSignal, type CostSelection, type MeaningPermission, type RequestInput, type ResourceBudget, type Store } from "necoherence";

const resource = Object.freeze({ kind: "test", name: "value" });
const resourceB = Object.freeze({ kind: "test", name: "basis" });
const readSetResources = [resource, resourceB] as const;
const budget: ResourceBudget = Object.freeze({
  pendingMaximum: { resource: "pending", maximum: 10n },
  inFlightMaximum: { resource: "in-flight", maximum: 10n },
  concurrentMaximum: { resource: "concurrent", maximum: 10n },
});
const identity = (revision: bigint): RequestIdentity => Object.freeze({ kind: "test", provenance: "reactive-request", revision });
const permission = (requestIdentity: RequestIdentity): MeaningPermission => Object.freeze({
  tag: "permitted",
  identity: requestIdentity,
  evidence: [],
});
const input = (requestIdentity: RequestIdentity): RequestInput => Object.freeze({
  identity: requestIdentity,
  footprint: { reads: [], writes: ["test:value"], effectClass: "Pure" as const },
  demand: { pending: 1n, inFlight: 1n, concurrent: 1n },
  permission: permission(requestIdentity),
});
const selection = (requestIdentity: RequestIdentity): CostSelection => Object.freeze({
  tag: "executeNow",
  identity: requestIdentity,
  evidence: { identifier: "test", digest: "test", artifactPath: "test" },
  cost: 0n,
});

const adapter = (): AsyncRequestAdapter<bigint> => ({
  issue(command) {
    return Object.freeze({ tag: "appliedSignal" as const, signal: { tag: "started" as const, identity: command.identity, handle: { value: `handle-${command.identity.revision}` } } });
  },
  cancel(command) {
    return Object.freeze({ tag: "appliedSignal" as const, signal: { tag: "cancelledAtAdapter" as const, identity: command.identity, handle: command.handle } });
  },
});

const fixtureStore = (): Store<bigint> => {
  const admission = snapshotStore<bigint>([[resource, { value: 0n }, 0n], [resourceB, { value: 0n }, 0n]]);
  if (admission.tag !== "Accepted") throw new Error("test store fixture must be admitted");
  return admission.value;
};

const acquisition = (current: Store<bigint>): ReadSetAcquisition<bigint> => {
  const result = acquireReadSet<bigint>(current, readSetResources);
  if (result.tag !== "Applied") throw new Error("test store must admit its read set");
  return result.value;
};

const request = (): AsyncRequest<bigint, bigint> => {
  const lifecycle = createSignal(empty("LatestWins", budget));
  const store = createStoreSignal(fixtureStore());
  const found = observe(store[0](), resource);
  if (found.tag !== "Found") throw new Error("test store must contain its resource");
  return {
    lifecycle,
    store,
    observation: { payload: found.payload, basis: { resource, revision: found.revision }, observedAt: 0n },
    readSetResources,
    readSetAcquisition: acquisition(store[0]()),
    mapCompletion: () => {
      throw new Error("mapCompletion must not run for stale or cancelled completions");
    },
    adapter: adapter(),
  };
};

const completion = (requestIdentity: RequestIdentity, handle: string): { readonly tag: "appliedSignal"; readonly signal: AdapterSignal<bigint> } => Object.freeze({
  tag: "appliedSignal" as const,
  signal: { tag: "completed" as const, identity: requestIdentity, handle: { value: handle }, value: 1n },
});

{
  const subject = request();
  let effects = 0;
  createEffect(() => { subject.store[0](); effects += 1; });
  const first = submitReactiveRequest(subject, input(identity(1n)));
  if (first.tag !== "accepted") throw new Error("submission must be accepted");
  assert.equal(first.tag, "accepted");
  const started = startReactiveRequest(subject, { accepted: first.accepted, selection: selection(identity(1n)) });
  assert.equal(started.tag, "publishing");
  const second = submitReactiveRequest(subject, input(identity(2n)));
  if (second.tag !== "accepted") throw new Error("submission must be accepted");
  assert.equal(second.tag, "accepted");
  const result = completeReactiveRequest(subject, { running: started.running, observed: completion(identity(1n), "handle-1") });
  assert.equal(result.tag, "superseded");
  const stored = observe(subject.store[0](), resource);
  assert.equal(stored.tag, "Found");
  if (stored.tag === "Found") assert.equal(stored.payload, 0n);
  assert.equal(effects, 1, "a stale completion must not update reactive effects");
}

{
  const subject = request();
  let effects = 0;
  createEffect(() => { subject.store[0](); effects += 1; });
  const submitted = submitReactiveRequest(subject, input(identity(3n)));
  if (submitted.tag !== "accepted") throw new Error("submission must be accepted");
  assert.equal(submitted.tag, "accepted");
  const started = startReactiveRequest(subject, { accepted: submitted.accepted, selection: selection(identity(3n)) });
  assert.equal(started.tag, "publishing");
  const result = cancelReactiveRequest(subject, { identity: identity(3n) });
  assert.equal(result.tag, "cancelled");
  const stored = observe(subject.store[0](), resource);
  assert.equal(stored.tag, "Found");
  if (stored.tag === "Found") assert.equal(stored.payload, 0n);
  assert.equal(effects, 1, "a cancellation completion must not update reactive effects");
}

{
  const requestIdentity = identity(4n);
  const lifecycle = createSignal(empty("LatestWins", budget));
  const store = createStoreSignal(fixtureStore());
  const found = observe(store[0](), resource);
  if (found.tag !== "Found") throw new Error("test store must contain its resource");
  let storeUpdates = 0;
  const subject: AsyncRequest<bigint, bigint> = {
    lifecycle,
    store,
    observation: { payload: found.payload, basis: { resource, revision: found.revision }, observedAt: 0n },
    readSetResources,
    readSetAcquisition: acquisition(store[0]()),
    mapCompletion: (_observation, _signal, readSet) => ({ tag: "Applied", value: { basis: readSet.observations[0].basis, intent: 1n } }),
    adapter: {
      issue(command, receiveCompletion) {
        receiveCompletion(completion(command.identity, `handle-${command.identity.revision}`));
        return Object.freeze({ tag: "appliedSignal" as const, signal: { tag: "started" as const, identity: command.identity, handle: { value: `handle-${command.identity.revision}` } } });
      },
      cancel(command) {
        return Object.freeze({ tag: "appliedSignal" as const, signal: { tag: "cancelledAtAdapter" as const, identity: command.identity, handle: command.handle } });
      },
    },
  };
  createEffect(() => { store[0](); storeUpdates += 1; });
  const submitted = submitReactiveRequest(subject, input(requestIdentity));
  if (submitted.tag !== "accepted") throw new Error("submission must be accepted");
  assert.equal(submitted.tag, "accepted");
  const started = startReactiveRequest(subject, { accepted: submitted.accepted, selection: selection(requestIdentity) });
  assert.equal(started.tag, "publishing");
  const stored = observe(store[0](), resource);
  assert.equal(stored.tag, "Found");
  if (stored.tag === "Found") assert.equal(stored.payload, 1n);
  assert.equal(storeUpdates, 2, "a synchronous completion callback must update the store once");
}

drainDeliveryDiagnostics();
drainRequestResults();

const deferredAdapter = (handle: string): { readonly adapter: AsyncRequestAdapter<bigint>; readonly fire: (observed: AdapterResult<AdapterSignal<bigint>, AdapterFailure>) => void } => {
  let stored: AsyncRequestCompletionReceiver<bigint> | undefined;
  return {
    adapter: {
      issue(command, receiveCompletion) {
        stored = receiveCompletion;
        return Object.freeze({ tag: "appliedSignal" as const, signal: { tag: "started" as const, identity: command.identity, handle: { value: handle } } });
      },
      cancel(command) {
        return Object.freeze({ tag: "appliedSignal" as const, signal: { tag: "cancelledAtAdapter" as const, identity: command.identity, handle: command.handle } });
      },
    },
    fire: observed => { stored?.(observed); },
  };
};
const mappingRequest = (intent: bigint): AsyncRequest<bigint, bigint> => {
  const base = request();
  return {
    ...base,
    mapCompletion: (_observation, _signal, readSet) => ({ tag: "Applied", value: { basis: readSet.observations[0].basis, intent } }),
  };
};

const inflightShared = request();
{
  assert.equal(submitReactiveRequest(inflightShared, input(identity(10n))).tag, "accepted");
  const rejected: TerminalRequestResult<bigint, bigint>[] = [];
  const rejecter: AsyncRequest<bigint, bigint> = { ...request(), store: inflightShared.store, receiver: result => rejected.push(result) };
  const dup = submitReactiveRequest(rejecter, input(identity(10n)));
  assert.equal(dup.tag, "submitRejected");
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].outcome.tag, "submitRejected");
  const joinDeliveries: TerminalRequestResult<bigint, bigint>[] = [];
  const joiner: AsyncRequest<bigint, bigint> = { ...request(), store: inflightShared.store, onDuplicate: "join", receiver: result => joinDeliveries.push(result) };
  const joined = submitReactiveRequest(joiner, input(identity(10n)));
  assert.equal(joined.tag, "submitRejected");
  assert.equal(joinDeliveries.length, 1);
  assert.equal(joinDeliveries[0].outcome.tag, "joined");
  const indDeliveries: TerminalRequestResult<bigint, bigint>[] = [];
  const independent: AsyncRequest<bigint, bigint> = { ...request(), store: inflightShared.store, onDuplicate: "independent", receiver: result => indDeliveries.push(result) };
  const resub = submitReactiveRequest(independent, input(identity(10n)));
  if (resub.tag !== "accepted") throw new Error("submission must be accepted");
  assert.equal(resub.tag, "accepted");
  if (resub.tag === "accepted") assert.equal(resub.accepted.identity.provenance, "reactive-request#1");
  assert.equal(indDeliveries.length, 0, "independent submission is not terminal");
}

{
  const delivered: TerminalRequestResult<bigint, bigint>[] = [];
  const channel = deferredAdapter("h-20");
  const subject: AsyncRequest<bigint, bigint> = { ...mappingRequest(5n), receiver: result => delivered.push(result), adapter: channel.adapter };
  const submitted = submitReactiveRequest(subject, input(identity(20n)));
  if (submitted.tag !== "accepted") throw new Error("submission must be accepted");
  assert.equal(submitted.tag, "accepted");
  const started = startReactiveRequest(subject, { accepted: submitted.accepted, selection: selection(identity(20n)) });
  assert.equal(started.tag, "publishing");
  channel.fire(completion(identity(20n), "h-20"));
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].outcome.tag, "applied");
  const delivered2: TerminalRequestResult<bigint, bigint>[] = [];
  const channel2 = deferredAdapter("h-21");
  const subject2: AsyncRequest<bigint, bigint> = { ...mappingRequest(6n), receiver: result => delivered2.push(result), adapter: channel2.adapter };
  const submitted2 = submitReactiveRequest(subject2, input(identity(21n)));
  if (submitted2.tag !== "accepted") throw new Error("submission must be accepted");
  const started2 = startReactiveRequest(subject2, { accepted: submitted2.accepted, selection: selection(identity(21n)) });
  assert.equal(started2.tag, "publishing");
  const cancelled = cancelReactiveRequest(subject2, { identity: identity(21n) });
  assert.equal(cancelled.tag, "cancelled");
  assert.equal(delivered2.length, 1);
  assert.equal(delivered2[0].outcome.tag, "cancelled");
  channel2.fire(completion(identity(21n), "h-21"));
  assert.equal(delivered2.length, 2, "a completion after cancellation must still be delivered, not dropped");
  assert.equal(delivered2[1].outcome.tag, "failed");
}

{
  const delivered: TerminalRequestResult<bigint, bigint>[] = [];
  const failing: AsyncRequest<bigint, bigint> = {
    ...request(),
    receiver: result => delivered.push(result),
    adapter: {
      issue(command, receiveCompletion) {
        receiveCompletion(completion(command.identity, "h-30"));
        return Object.freeze({ tag: "adapterFailed" as const, failure: { tag: "startAdapterFailure" as const, identity: command.identity, detail: "boom" } });
      },
      cancel: adapter().cancel,
    },
  };
  const submitted = submitReactiveRequest(failing, input(identity(30n)));
  if (submitted.tag !== "accepted") throw new Error("submission must be accepted");
  const started = startReactiveRequest(failing, { accepted: submitted.accepted, selection: selection(identity(30n)) });
  assert.equal(started.tag, "failed");
  const diagnostics = drainDeliveryDiagnostics();
  assert.ok(diagnostics.some(d => d.tag === "OrphanCompletion" && d.reason === "start-failed"), "a buffered completion on start failure must be recorded");
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].outcome.tag, "failed");
}

{
  const delivered: TerminalRequestResult<bigint, bigint>[] = [];
  const channel = deferredAdapter("h-40");
  const subject: AsyncRequest<bigint, bigint> = {
    ...request(),
    receiver: result => delivered.push(result),
    adapter: channel.adapter,
  };
  const submitted = submitReactiveRequest(subject, input(identity(40n)));
  if (submitted.tag !== "accepted") throw new Error("submission must be accepted");
  const started = startReactiveRequest(subject, { accepted: submitted.accepted, selection: selection(identity(40n)) });
  assert.equal(started.tag, "publishing");
  channel.fire(completion(identity(40n), "h-40"));
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].outcome.tag, "mapperFailure", "a mapper failure on the async path must reach the receiver");
}

{
  drainRequestResults();
  const throwing: AsyncRequest<bigint, bigint> = {
    ...request(),
    store: inflightShared.store,
    receiver: () => { throw new Error("receiver boom"); },
  };
  const dup = submitReactiveRequest(throwing, input(identity(10n)));
  assert.equal(dup.tag, "submitRejected");
  const diagnostics = drainDeliveryDiagnostics();
  assert.ok(diagnostics.some(d => d.tag === "ReceiverFailure"), "a receiver exception must be recorded");
  const retained = drainRequestResults();
  assert.ok(retained.some(r => r.identity.revision === 10n && r.outcome.tag === "submitRejected"), "a result whose receiver failed must be re-obtainable");
}

{
  drainDeliveryDiagnostics();
  const delivered: TerminalRequestResult<bigint, bigint>[] = [];
  const channel = deferredAdapter("h-60");
  const subject: AsyncRequest<bigint, bigint> = { ...mappingRequest(9n), receiver: result => delivered.push(result), adapter: channel.adapter };
  const submitted = submitReactiveRequest(subject, input(identity(60n)));
  if (submitted.tag !== "accepted") throw new Error("submission must be accepted");
  const started = startReactiveRequest(subject, { accepted: submitted.accepted, selection: selection(identity(60n)) });
  assert.equal(started.tag, "publishing");
  if (started.tag === "publishing") {
    completeReactiveRequest(subject, { running: started.running, observed: completion(identity(60n), "h-60") });
    completeReactiveRequest(subject, { running: started.running, observed: completion(identity(60n), "h-60") });
  }
  assert.equal(delivered.length, 2, "a duplicate completion must still be delivered as a closed result");
  assert.equal(delivered[1].outcome.tag, "failed");
  const stale = completeReactiveRequest(subject, { running: { identity: identity(60n), handle: { value: "stale-handle" } }, observed: completion(identity(60n), "stale-handle") });
  assert.equal(stale.tag, "failed");
  const browser = createBrowserRequestAdapter(new Map([["test:reactive-request:61", Object.freeze({ tag: "Timer" as const, delay: 0 })]]));
  let received: AdapterResult<AdapterSignal<void>, AdapterFailure> | undefined;
  const issued = browser.issue({ tag: "startCommand", identity: identity(61n), footprint: { reads: [], writes: [], effectClass: "Pure" } }, observed => { received = observed; });
  assert.equal(issued.tag, "appliedSignal");
  if (issued.tag === "appliedSignal" && issued.signal.tag === "started") {
    assert.ok(issued.signal.handle.value.startsWith("rt-"), "adapter handles carry a runtime epoch");
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(received && received.tag === "appliedSignal" && received.signal.tag === "completed");
    const staleCancel = browser.cancel({ tag: "cancelCommand", identity: identity(61n), handle: issued.signal.handle });
    assert.equal(staleCancel.tag, "adapterFailed");
    const foreignCancel = browser.cancel({ tag: "cancelCommand", identity: identity(61n), handle: { value: "foreign:token" } });
    assert.equal(foreignCancel.tag, "adapterFailed");
    const diagnostics = drainDeliveryDiagnostics();
    assert.ok(diagnostics.some(d => d.tag === "OrphanCompletion" && d.reason === "foreign-runtime"), "a foreign-runtime handle must be recorded");
  }
}

{
  drainDeliveryDiagnostics();
  drainRequestResults();
  const delivered: TerminalRequestResult<bigint, bigint>[] = [];
  const flooding: AsyncRequest<bigint, bigint> = {
    ...request(),
    receiver: result => delivered.push(result),
    adapter: {
      issue(command, receiveCompletion) {
        for (let i = 0; i < 70; i += 1) receiveCompletion(completion(command.identity, `h-70-${i}`));
        return Object.freeze({ tag: "appliedSignal" as const, signal: { tag: "started" as const, identity: command.identity, handle: { value: "h-70" } } });
      },
      cancel: adapter().cancel,
    },
  };
  const submitted = submitReactiveRequest(flooding, input(identity(70n)));
  if (submitted.tag !== "accepted") throw new Error("submission must be accepted");
  startReactiveRequest(flooding, { accepted: submitted.accepted, selection: selection(identity(70n)) });
  const capacityDiagnostics = drainDeliveryDiagnostics();
  assert.equal(capacityDiagnostics.filter(d => d.tag === "DeliveryCapacityExceeded").length, 1, "one overflow records one capacity diagnostic");
  assert.ok(delivered.some(d => d.outcome.tag === "failed"), "excess completions are delivered as closed failures, not dropped");
  drainRequestResults();
  let dispose: (() => void) | undefined;
  let deliveredToDisposed = 0;
  const channel = deferredAdapter("h-71");
  const held: AsyncRequest<bigint, bigint> = { ...mappingRequest(7n), receiver: () => { deliveredToDisposed += 1; }, adapter: channel.adapter };
  createRoot(d => {
    dispose = d;
    const submitted2 = submitReactiveRequest(held, input(identity(71n)));
    if (submitted2.tag !== "accepted") throw new Error("submission must be accepted");
    const started2 = startReactiveRequest(held, { accepted: submitted2.accepted, selection: selection(identity(71n)) });
    assert.equal(started2.tag, "publishing");
  });
  dispose?.();
  channel.fire(completion(identity(71n), "h-71"));
  assert.equal(deliveredToDisposed, 0, "a stopped owner's callback must not receive delivery");
  const retained = drainRequestResults();
  assert.ok(retained.some(r => r.identity.revision === 71n), "the result for a disposed receiver owner is retained until drain");
}

{
  const storeA = request();
  const storeB = request();
  const sameId = identity(80n);
  assert.equal(submitReactiveRequest(storeA, input(sameId)).tag, "accepted");
  assert.equal(submitReactiveRequest(storeB, input(sameId)).tag, "accepted", "independent store instances must not collide on RequestIdentity");

  const shared = request();
  const colonA: RequestIdentity = Object.freeze({ kind: "a:b", provenance: "c", revision: 81n });
  const colonB: RequestIdentity = Object.freeze({ kind: "a", provenance: "b:c", revision: 81n });
  assert.equal(submitReactiveRequest(shared, input(colonA)).tag, "accepted");
  assert.equal(submitReactiveRequest({ ...request(), store: shared.store }, input(colonB)).tag, "accepted", "colons in kind and provenance must not collide");

  let cancelCalls = 0;
  const channel = deferredAdapter("h-82");
  const normal: AsyncRequest<bigint, bigint> = {
    ...mappingRequest(42n),
    adapter: {
      issue: channel.adapter.issue,
      cancel(command) {
        cancelCalls += 1;
        return channel.adapter.cancel(command);
      },
    },
  };
  createRoot(dispose => {
    const submitted = submitReactiveRequest(normal, input(identity(82n)));
    if (submitted.tag !== "accepted") throw new Error("submission must be accepted");
    const started = startReactiveRequest(normal, { accepted: submitted.accepted, selection: selection(identity(82n)) });
    assert.equal(started.tag, "publishing");
    channel.fire(completion(identity(82n), "h-82"));
    dispose();
  });
  assert.equal(cancelCalls, 0, "owner disposal after normal completion must not emit a spurious cancel");
}

console.log("reactive request lifecycle: 3 cases passed");
console.log("reactive request delivery: 8 witness cases passed");

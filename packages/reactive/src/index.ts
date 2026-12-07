import {
  applyCompletionObservation,
  applyStartObservation,
  applyStore,
  commandOf,
  coherent,
  decideCancel,
  decideStart,
  deriveConcurrent,
  deriveInFlight,
  derivePending,
  empty,
  observe,
  reconcile,
  storeEntries,
  submit,
  valueFailure,
  withBasis,
  worldOfStore,
} from "necoherence";
import type {
  Accepted,
  AdapterCommand,
  AdapterFailure,
  AdapterResult,
  AdapterSignal,
  Basis,
  CancelDecisionResult,
  Command,
  CompletionObservationResult,
  CostSelection,
  ExecutionHandle,
  MeaningPermission,
  Observation,
  Outcome,
  Reconciliation,
  Rejected,
  RequestEffectClass,
  RequestFootprint,
  RequestIdentity,
  RequestInput,
  RequestProgressionSnapshot,
  ResourceDemand,
  ResourceId,
  Revision,
  Running,
  StaleBasis,
  StartDecisionResult,
  StartObservationResult,
  Store,
  SubmitResult,
  UnknownResource,
  ValueFailure,
  World,
} from "necoherence";

export {
  applyCompletionObservation,
  applyStartObservation,
  commandOf,
  coherent,
  decideCancel,
  decideStart,
  deriveConcurrent,
  deriveInFlight,
  derivePending,
  empty,
  observe,
  reconcile,
  submit,
  valueFailure,
  withBasis,
  worldOfStore,
};
export type {
  Accepted,
  AdapterCommand,
  AdapterFailure,
  AdapterResult,
  AdapterSignal,
  Basis,
  CancelDecisionResult,
  Command,
  CompletionObservationResult,
  CostSelection,
  ExecutionHandle,
  MeaningPermission,
  Observation,
  Outcome,
  Reconciliation,
  RequestEffectClass,
  RequestFootprint,
  RequestIdentity,
  RequestInput,
  RequestProgressionSnapshot,
  ResourceDemand,
  ResourceId,
  Revision,
  Running,
  StaleBasis,
  StartDecisionResult,
  StartObservationResult,
  Store,
  SubmitResult,
  UnknownResource,
  ValueFailure,
  World,
};

export const outcomeTags = ["Applied", "Rejected", "Conflicted", "BoundaryFailed"] as const;
export type Cleanup = () => void;

export type EvaluationFailure =
  | { readonly tag: "EvaluationCycle"; readonly round: bigint; readonly phase: "derivation" | "publication"; readonly computation: string; readonly path: readonly string[] }
  | { readonly tag: "EvaluationBoundExceeded"; readonly round: bigint; readonly phase: "derivation" | "publication"; readonly steps: number; readonly bound: number }
  | { readonly tag: "EvaluationCapacityExceeded"; readonly round: bigint; readonly pending: number; readonly bound: number }
  | { readonly tag: "SubscriberFailure"; readonly round: bigint; readonly phase: "derivation" | "publication"; readonly computation: string; readonly error: unknown; readonly unprocessed: number };

export type LifecycleFailure =
  | { readonly tag: "CleanupFailure"; readonly owner: string; readonly ordinal: number; readonly error: unknown }
  | { readonly tag: "UnownedCleanup"; readonly reason: "no-owner" | "disposed" }
  | { readonly tag: "DisposalRegistration"; readonly owner: string }
  | { readonly tag: "DoubleDisposal"; readonly owner: string }
  | { readonly tag: "UnownedProvide"; readonly reason: "no-owner" | "disposed" }
  | { readonly tag: "RootConstructionFailure"; readonly error: unknown }
  | { readonly tag: "SinkInitialRunFailure"; readonly sink: string; readonly error: unknown };

interface SourceNode<A> {
  readonly kind: "source";
  readonly id: number;
  value: A;
  revision: bigint;
  readonly dependents: Set<EvalNode>;
}
type DerivedState<A> =
  | { readonly tag: "uninitialized" }
  | { readonly tag: "ready"; readonly value: A }
  | { readonly tag: "failed"; readonly error: unknown };
interface DerivedNode<A> {
  readonly kind: "derived";
  readonly id: number;
  state: DerivedState<A>;
  revision: bigint;
  readonly derive: () => A;
  readonly deps: Set<ReadableNode<unknown>>;
  readonly basis: Map<ReadableNode<unknown>, bigint>;
  readonly dependents: Set<EvalNode>;
  running: boolean;
  readonly owner: Owner | undefined;
  scope: Owner;
  generation: number;
}
type SinkState = "idle" | "running" | "disposed";
interface SinkNode {
  readonly kind: "sink";
  readonly id: number;
  readonly deps: Set<ReadableNode<unknown>>;
  state: SinkState;
  cleanup: Cleanup | undefined;
  readonly run: () => void | Cleanup;
  readonly owner: Owner | undefined;
  scope: Owner;
  generation: number;
}
type ReadableNode<A> = SourceNode<A> | DerivedNode<A>;
type EvalNode = DerivedNode<unknown> | SinkNode;

export type OwnerState = "alive" | "disposing" | "disposed";
export interface Owner {
  readonly id: number;
  readonly parent: Owner | undefined;
  readonly cleanups: Cleanup[];
  readonly children: Set<Owner>;
  readonly contexts: Map<symbol, unknown>;
  state: OwnerState;
}

const MAX_PENDING = 1024;
const MAX_EVALUATION_STEPS = 10_000;
const MAX_DIAGNOSTICS = 64;
const pendingSinks = new Set<SinkNode>();
const evaluationDiagnostics: EvaluationFailure[] = [];
const lifecycleDiagnostics: LifecycleFailure[] = [];
let batchDepth = 0;
let flushing = false;
let evaluationDepth = 0;
let evaluationRound = 0n;
let nodeCounter = 0;
let activeReader: EvalNode | undefined;
let activeOwner: Owner | undefined;

class CycleError extends Error {}

const applied = <A>(value: A): Outcome<A, never, never, never> => Object.freeze({ tag: "Applied", value });

export function drainEvaluationDiagnostics(): readonly EvaluationFailure[] {
  return evaluationDiagnostics.splice(0);
}
const recordFailure = (failure: EvaluationFailure): void => {
  evaluationDiagnostics.push(failure);
  if (evaluationDiagnostics.length > MAX_DIAGNOSTICS) evaluationDiagnostics.splice(0, evaluationDiagnostics.length - MAX_DIAGNOSTICS);
};
export function drainLifecycleDiagnostics(): readonly LifecycleFailure[] {
  return lifecycleDiagnostics.splice(0);
}
const recordLifecycleFailure = (failure: LifecycleFailure): void => {
  lifecycleDiagnostics.push(failure);
  if (lifecycleDiagnostics.length > MAX_DIAGNOSTICS) lifecycleDiagnostics.splice(0, lifecycleDiagnostics.length - MAX_DIAGNOSTICS);
};
const newOwner = (parent: Owner | undefined, attach: boolean): Owner => {
  nodeCounter += 1;
  const owner: Owner = { id: nodeCounter, parent, cleanups: [], children: new Set(), contexts: new Map(), state: "alive" };
  if (attach) parent?.children.add(owner);
  return owner;
};
const newScope = (owner: Owner | undefined): Owner => newOwner(owner, false);
const runCleanupCollected = (ownerLabel: string, ordinal: number, cleanup: Cleanup): void => {
  try {
    cleanup();
  } catch (error) {
    recordLifecycleFailure({ tag: "CleanupFailure", owner: ownerLabel, ordinal, error });
  }
};
const retireScope = (node: EvalNode): void => {
  disposeOwner(node.scope);
  node.scope = newScope(node.owner);
  node.generation += 1;
};

const releaseDeps = (node: EvalNode): void => {
  for (const dep of node.deps) dep.dependents.delete(node);
  node.deps.clear();
};
const deriveNode = (node: DerivedNode<unknown>): void => {
  if (node.running) throw new CycleError(`derived-${node.id}`);
  node.running = true;
  releaseDeps(node);
  node.basis.clear();
  retireScope(node);
  const previousReader = activeReader;
  const previousOwner = activeOwner;
  activeReader = node;
  activeOwner = node.scope;
  evaluationDepth += 1;
  try {
    const next = node.derive();
    const changed = node.state.tag !== "ready" || !Object.is(node.state.value, next);
    if (changed) {
      node.state = { tag: "ready", value: next };
      node.revision += 1n;
    }
  } catch (error) {
    if (error instanceof CycleError) throw error;
    node.state = { tag: "failed", error };
    node.revision += 1n;
    recordFailure({ tag: "SubscriberFailure", round: evaluationRound, phase: "derivation", computation: `derived-${node.id}`, error, unprocessed: pendingSinks.size });
  } finally {
    activeReader = previousReader;
    activeOwner = previousOwner;
    evaluationDepth -= 1;
    node.running = false;
  }
};
const settle = (node: DerivedNode<unknown>): void => {
  if (node.state.tag === "uninitialized") {
    deriveNode(node);
    return;
  }
  for (const [dep, recorded] of node.basis) {
    if (dep.kind === "derived") settle(dep);
    if (dep.revision !== recorded) {
      deriveNode(node);
      return;
    }
  }
};
const readNode = <A>(node: ReadableNode<A>): A => {
  if (node.kind === "derived") {
    try {
      settle(node);
    } catch (error) {
      if (error instanceof CycleError && evaluationDepth === 0) {
        recordFailure({ tag: "EvaluationCycle", round: evaluationRound, phase: "derivation", computation: `derived-${node.id}`, path: [String(error.message)] });
      }
      throw error;
    }
  }
  const reader = activeReader;
  if (reader) {
    reader.deps.add(node as ReadableNode<unknown>);
    (node as ReadableNode<unknown>).dependents.add(reader);
    if (reader.kind === "derived") reader.basis.set(node as ReadableNode<unknown>, node.revision);
  }
  if (node.kind === "source") return node.value;
  if (node.state.tag === "failed") throw node.state.error;
  if (node.state.tag === "uninitialized") throw new Error(`derived-${node.id} is uninitialized`);
  return node.state.value;
};
const markDependentsDirty = (node: ReadableNode<unknown>): void => {
  const visited = new Set<EvalNode>();
  const queue: EvalNode[] = [...node.dependents];
  for (let i = 0; i < queue.length; i += 1) {
    const target = queue[i] as EvalNode;
    if (visited.has(target)) continue;
    visited.add(target);
    if (target.kind === "sink") {
      if (target.state !== "disposed") {
        pendingSinks.add(target);
        if (pendingSinks.size > MAX_PENDING) recordFailure({ tag: "EvaluationCapacityExceeded", round: evaluationRound, pending: pendingSinks.size, bound: MAX_PENDING });
      }
    } else {
      const before = target.revision;
      try {
        settle(target);
      } catch (error) {
        if (error instanceof CycleError) {
          recordFailure({ tag: "EvaluationCycle", round: evaluationRound, phase: "derivation", computation: `derived-${target.id}`, path: [String(error.message)] });
          continue;
        }
        recordFailure({ tag: "SubscriberFailure", round: evaluationRound, phase: "derivation", computation: `derived-${target.id}`, error, unprocessed: pendingSinks.size });
        continue;
      }
      if (target.revision !== before) for (const next of target.dependents) queue.push(next);
    }
  }
};
const writeSource = <A>(source: SourceNode<A>, next: A): void => {
  if (Object.is(source.value, next)) return;
  source.value = next;
  source.revision += 1n;
  markDependentsDirty(source);
  if (batchDepth === 0) flushEvaluation();
};
const isSinkDisposed = (sink: SinkNode): boolean => sink.state === "disposed";
const runSink = (sink: SinkNode): void => {
  if (sink.state !== "idle") return;
  sink.state = "running";
  releaseDeps(sink);
  const previousCleanup = sink.cleanup;
  sink.cleanup = undefined;
  if (previousCleanup) {
    runCleanupCollected(`owner-${sink.scope.id}`, 0, previousCleanup);
  }
  if (isSinkDisposed(sink)) {
    disposeOwner(sink.scope);
    return;
  }
  retireScope(sink);
  if (isSinkDisposed(sink)) {
    disposeOwner(sink.scope);
    return;
  }
  const previousReader = activeReader;
  const previousOwner = activeOwner;
  activeReader = sink;
  activeOwner = sink.scope;
  evaluationDepth += 1;
  let returnedCleanup: Cleanup | undefined;
  try {
    returnedCleanup = sink.run() ?? undefined;
  } finally {
    activeReader = previousReader;
    activeOwner = previousOwner;
    evaluationDepth -= 1;
    if (isSinkDisposed(sink)) {
      if (returnedCleanup) runCleanupCollected(`owner-${sink.scope.id}`, 0, returnedCleanup);
      releaseDeps(sink);
      disposeOwner(sink.scope);
    } else {
      sink.cleanup = returnedCleanup;
      sink.state = "idle";
    }
  }
};
const flushEvaluation = (): void => {
  if (flushing) return;
  flushing = true;
  evaluationRound += 1n;
  let steps = 0;
  try {
    while (pendingSinks.size > 0) {
      const sink = pendingSinks.values().next().value as SinkNode;
      pendingSinks.delete(sink);
      if (sink.state === "disposed") continue;
      steps += 1;
      if (steps > MAX_EVALUATION_STEPS) {
        recordFailure({ tag: "EvaluationBoundExceeded", round: evaluationRound, phase: "publication", steps, bound: MAX_EVALUATION_STEPS });
        return;
      }
      try {
        runSink(sink);
      } catch (error) {
        if (error instanceof CycleError) {
          recordFailure({ tag: "EvaluationCycle", round: evaluationRound, phase: "publication", computation: `sink-${sink.id}`, path: [String(error.message)] });
        } else {
          recordFailure({ tag: "SubscriberFailure", round: evaluationRound, phase: "publication", computation: `sink-${sink.id}`, error, unprocessed: pendingSinks.size });
        }
      }
    }
  } finally {
    flushing = false;
  }
};

export function createSignal<A>(initial: A): readonly [() => A, (next: A) => void] {
  nodeCounter += 1;
  const source: SourceNode<A> = { kind: "source", id: nodeCounter, value: initial, revision: 0n, dependents: new Set() };
  return [() => readNode(source), next => writeSource(source, next)] as const;
}

export function createMemo<A>(read: () => A): () => A {
  nodeCounter += 1;
  const owner = activeOwner;
  const derived: DerivedNode<A> = { kind: "derived", id: nodeCounter, state: { tag: "uninitialized" }, revision: 0n, derive: read, deps: new Set(), basis: new Map(), dependents: new Set(), running: false, owner, scope: newScope(owner), generation: 0 };
  return () => readNode(derived);
}

export function createEffect(run: () => void | Cleanup): void {
  nodeCounter += 1;
  const owner = activeOwner;
  const sink: SinkNode = { kind: "sink", id: nodeCounter, deps: new Set(), state: "idle", cleanup: undefined, run, owner, scope: newScope(owner), generation: 0 };
  onCleanup(() => {
    if (sink.state === "disposed") return;
    const wasRunning = sink.state === "running";
    sink.state = "disposed";
    pendingSinks.delete(sink);
    releaseDeps(sink);
    try {
      sink.cleanup?.();
    } finally {
      sink.cleanup = undefined;
      if (!wasRunning) disposeOwner(sink.scope);
    }
  });
  try {
    runSink(sink);
  } catch (error) {
    if (!isSinkDisposed(sink)) {
      sink.state = "disposed";
      releaseDeps(sink);
      disposeOwner(sink.scope);
    }
    recordLifecycleFailure({ tag: "SinkInitialRunFailure", sink: `sink-${sink.id}`, error });
    throw error;
  }
}

const disposeOwner = (owner: Owner): void => {
  if (owner.state !== "alive") {
    recordLifecycleFailure({ tag: "DoubleDisposal", owner: `owner-${owner.id}` });
    return;
  }
  owner.state = "disposing";
  for (const child of [...owner.children]) disposeOwner(child);
  owner.children.clear();
  const cleanups = owner.cleanups.splice(0).reverse();
  const previousOwner = activeOwner;
  const previousReader = activeReader;
  activeOwner = owner;
  activeReader = undefined;
  try {
    for (let i = 0; i < cleanups.length; i += 1) runCleanupCollected(`owner-${owner.id}`, i, cleanups[i] as Cleanup);
  } finally {
    activeOwner = previousOwner;
    activeReader = previousReader;
  }
  owner.contexts.clear();
  owner.state = "disposed";
  owner.parent?.children.delete(owner);
};

export function createRoot<T>(run: (dispose: () => void) => T): T {
  const owner = newOwner(activeOwner, true);
  const previous = activeOwner;
  activeOwner = owner;
  try {
    return run(() => disposeOwner(owner));
  } catch (error) {
    disposeOwner(owner);
    recordLifecycleFailure({ tag: "RootConstructionFailure", error });
    throw error;
  } finally {
    activeOwner = previous;
  }
}

export function getOwner(): Owner | undefined {
  return activeOwner;
}

export function onCleanup(cleanup: Cleanup): void {
  const owner = activeOwner;
  if (!owner) {
    recordLifecycleFailure({ tag: "UnownedCleanup", reason: "no-owner" });
    return;
  }
  if (owner.state === "disposing") {
    recordLifecycleFailure({ tag: "DisposalRegistration", owner: `owner-${owner.id}` });
    cleanup();
    return;
  }
  if (owner.state === "disposed") {
    recordLifecycleFailure({ tag: "UnownedCleanup", reason: "disposed" });
    return;
  }
  owner.cleanups.push(cleanup);
}
export interface Context<A> { readonly id: symbol; readonly defaultValue: A; }
export function createContext<A>(defaultValue: A): Context<A> { return { id: Symbol(), defaultValue }; }
export function useContext<A>(context: Context<A>): A {
  for (let owner = activeOwner; owner; owner = owner.parent) {
    if (owner.contexts.has(context.id)) return owner.contexts.get(context.id) as A;
  }
  return context.defaultValue;
}
export function provideContext<A>(context: Context<A>, value: A): Cleanup {
  const owner = activeOwner;
  if (!owner) {
    recordLifecycleFailure({ tag: "UnownedProvide", reason: "no-owner" });
    return () => undefined;
  }
  if (owner.state === "disposed") {
    recordLifecycleFailure({ tag: "UnownedProvide", reason: "disposed" });
    return () => undefined;
  }
  if (owner.state === "disposing") {
    recordLifecycleFailure({ tag: "DisposalRegistration", owner: `owner-${owner.id}` });
    return () => undefined;
  }
  const had = owner.contexts.has(context.id);
  const previous = owner.contexts.get(context.id);
  owner.contexts.set(context.id, value);
  const cleanup = (): void => {
    if (had) owner.contexts.set(context.id, previous);
    else owner.contexts.delete(context.id);
  };
  owner.cleanups.push(cleanup);
  return cleanup;
}
export function batch(run: () => void): void {
  batchDepth += 1;
  try {
    run();
  } finally {
    batchDepth -= 1;
  }
  if (batchDepth === 0) flushEvaluation();
}

export function untrack<T>(run: () => T): T {
  const previousReader = activeReader;
  activeReader = undefined;
  try {
    return run();
  } finally {
    activeReader = previousReader;
  }
}

export type StoreSignal<A> = readonly [read: () => A, write: (next: A) => void];
export function createStoreSignal<A>(initial: A): StoreSignal<A> { return createSignal(initial); }

export type ComputationId = string;
export type Place = string;
export type PlaceSet = ReadonlySet<Place>;
export type CommutationPermission = "Commutes" | "Ordered";

export interface SemanticsIdentity {
  readonly identifier: string;
  readonly revision: string;
}

export interface ComputationPlaceDeclaration {
  readonly computationId: ComputationId;
  readonly readPlaces: PlaceSet;
  readonly writePlaces: PlaceSet;
  readonly effectClass: RequestEffectClass;
}

export interface ComputationExecutionInfo {
  readonly readPlaces: PlaceSet;
  readonly writePlaces: PlaceSet;
  readonly effectClass: RequestEffectClass;
  readonly permissions: ReadonlyMap<ComputationId, CommutationPermission>;
}

export interface PermissionGraph {
  readonly revision: bigint;
  readonly semantics: SemanticsIdentity;
  readonly computations: ReadonlyMap<ComputationId, ComputationExecutionInfo>;
}

export interface ComputationPair {
  readonly left: ComputationId;
  readonly right: ComputationId;
}

export interface DeclareComputationPlacesInput {
  readonly graph: PermissionGraph;
  readonly declaration: ComputationPlaceDeclaration;
}

export interface StoreSnapshot<A> {
  readonly stores: ReadonlyMap<string, Store<A>>;
}

export interface OrderPermission {
  readonly pair: ComputationPair;
  readonly verdict: CommutationPermission;
  readonly graphRevision: bigint;
  readonly semantics: SemanticsIdentity;
  readonly leftReadPlaces: PlaceSet;
  readonly leftWritePlaces: PlaceSet;
  readonly rightReadPlaces: PlaceSet;
  readonly rightWritePlaces: PlaceSet;
}

export interface ActualFootprint {
  readonly reads: readonly Place[];
  readonly writes: readonly Place[];
}

export interface EffectRecord {
  readonly computationId: ComputationId;
  readonly effect: string;
}

export interface EffectRecorder {
  record(record: EffectRecord): void;
  entries(): readonly EffectRecord[];
}

export interface PairFailure {
  readonly failingCommand: "left" | "right";
  readonly position: 0 | 1;
  readonly failure: UpdateOutcomeFailure;
}

export interface UpdateOutcomeFailure {
  readonly tag: "UpdateOutcomeFailure";
  readonly outcome: Exclude<Outcome<readonly [unknown, Store<unknown>], unknown, unknown, ValueFailure>, { readonly tag: "Applied" }>;
  readonly report?: OrderEquivalenceReport;
  readonly leftFailure?: PairFailure;
  readonly rightFailure?: PairFailure;
}

export interface ProjectionFailure {
  readonly tag: "ProjectionFailure";
  readonly failure: unknown;
}

export interface UnknownComputation {
  readonly tag: "UnknownComputation";
  readonly computationId: ComputationId;
}

export interface DuplicateComputation {
  readonly tag: "DuplicateComputation";
  readonly computationId: ComputationId;
}

export interface OrderedComputation {
  readonly tag: "OrderedComputation";
}

export interface StalePermission {
  readonly tag: "StalePermission";
  readonly permissionRevision: bigint;
  readonly graphRevision: bigint;
}

export interface SemanticsMismatch {
  readonly tag: "SemanticsMismatch";
  readonly expected: SemanticsIdentity;
  readonly actual: SemanticsIdentity;
}

export interface FootprintUnderReport {
  readonly tag: "FootprintUnderReport";
  readonly computationId: ComputationId;
  readonly missingReads: readonly Place[];
  readonly missingWrites: readonly Place[];
}

export interface FootprintUnknown {
  readonly tag: "FootprintUnknown";
  readonly computationId: ComputationId;
  readonly detail: string;
}

export interface EffectNotRepeatable {
  readonly tag: "EffectNotRepeatable";
  readonly computationId: ComputationId;
}

export type EquivalenceVerdict = "Equivalent" | "Divergent" | "NotEvaluated";

export interface EquivalenceField {
  readonly verdict: EquivalenceVerdict;
  readonly detail?: string;
}

export interface OrderEquivalenceReport {
  readonly value: EquivalenceField;
  readonly failure: EquivalenceField;
  readonly trace: EquivalenceField;
}

export interface OrderIndependenceMismatch {
  readonly tag: "OrderIndependenceMismatch";
  readonly dimension: "value" | "failure" | "trace";
  readonly report: OrderEquivalenceReport;
  readonly leftFailure?: PairFailure;
  readonly rightFailure?: PairFailure;
}

export type OrderFreedomFailure =
  | UpdateOutcomeFailure
  | ProjectionFailure
  | UnknownComputation
  | DuplicateComputation
  | OrderedComputation
  | OrderIndependenceMismatch
  | StalePermission
  | SemanticsMismatch
  | FootprintUnderReport
  | FootprintUnknown
  | EffectNotRepeatable;

export interface OrderIndependenceObservation<A, P> {
  readonly leftThenRight: StoreSnapshot<A>;
  readonly rightThenLeft: StoreSnapshot<A>;
  readonly leftProjection: P;
  readonly rightProjection: P;
}

export interface OrderEquivalenceSemantics<A, P> {
  readonly permission: OrderPermission;
  readonly report: OrderEquivalenceReport;
  readonly orderIndependence: OrderIndependenceObservation<A, P>;
}

export type Projection<A, P> = (snapshot: StoreSnapshot<A>) => Outcome<P, unknown, unknown, unknown>;

export interface ComputationCommand<A> {
  readonly computationId: ComputationId;
  readonly command: Command<A>;
}

export interface VerifyOrderEquivalenceInput<A, P> {
  readonly graph: PermissionGraph;
  readonly commands: { readonly left: ComputationCommand<A>; readonly right: ComputationCommand<A> };
  readonly storeSnapshot: StoreSnapshot<A>;
  readonly project: Projection<A, P>;
  readonly actualFootprints?: { readonly left: ActualFootprint | null; readonly right: ActualFootprint | null };
  readonly effectTrace?: EffectRecorder;
}

export type ResidualStatus = "measured" | "unanalyzable";

export interface ResidualItem {
  readonly subject: string;
  readonly status: ResidualStatus;
  readonly detail: string;
}

export interface ResidualReport {
  readonly measured: readonly ResidualItem[];
  readonly unanalyzable: readonly ResidualItem[];
}

const hasIntersection = (left: PlaceSet, right: PlaceSet): boolean => {
  for (const place of left) if (right.has(place)) return true;
  return false;
};

export interface ComputationPlaces {
  readonly readPlaces: PlaceSet;
  readonly writePlaces: PlaceSet;
}

const permissionFor = (left: ComputationPlaces, right: ComputationPlaces): CommutationPermission =>
  hasIntersection(left.writePlaces, right.writePlaces)
  || hasIntersection(left.writePlaces, right.readPlaces)
  || hasIntersection(right.writePlaces, left.readPlaces)
    ? "Ordered"
    : "Commutes";

const computationsWithPermissions = (declarations: ReadonlyMap<ComputationId, ComputationPlaceDeclaration>): ReadonlyMap<ComputationId, ComputationExecutionInfo> => {
  const computations = new Map<ComputationId, ComputationExecutionInfo>();
  for (const [computationId, declaration] of declarations) {
    const permissions = new Map<ComputationId, CommutationPermission>();
    for (const [otherId, otherDeclaration] of declarations) {
      if (otherId === computationId) continue;
      permissions.set(otherId, permissionFor(declaration, otherDeclaration));
    }
    computations.set(computationId, Object.freeze({
      readPlaces: new Set(declaration.readPlaces),
      writePlaces: new Set(declaration.writePlaces),
      effectClass: declaration.effectClass,
      permissions,
    }));
  }
  return computations;
};

export function createPermissionGraph(semantics: SemanticsIdentity): PermissionGraph {
  return Object.freeze({ revision: 0n, semantics, computations: new Map() });
}

export function declareComputationPlaces(input: DeclareComputationPlacesInput): Outcome<PermissionGraph, DuplicateComputation, never, never> {
  if (input.graph.computations.has(input.declaration.computationId)) {
    return { tag: "Rejected", reason: { tag: "DuplicateComputation", computationId: input.declaration.computationId } };
  }
  const declarations = new Map<ComputationId, ComputationPlaceDeclaration>();
  for (const [computationId, entry] of input.graph.computations) {
    declarations.set(computationId, {
      computationId,
      readPlaces: entry.readPlaces,
      writePlaces: entry.writePlaces,
      effectClass: entry.effectClass,
    });
  }
  declarations.set(input.declaration.computationId, {
    computationId: input.declaration.computationId,
    readPlaces: new Set(input.declaration.readPlaces),
    writePlaces: new Set(input.declaration.writePlaces),
    effectClass: input.declaration.effectClass,
  });
  return applied(Object.freeze({
    revision: input.graph.revision + 1n,
    semantics: input.graph.semantics,
    computations: computationsWithPermissions(declarations),
  }));
}

export function issueOrderPermission(graph: PermissionGraph, pair: ComputationPair): Outcome<OrderPermission, UnknownComputation, never, never> {
  const left = graph.computations.get(pair.left);
  if (!left) return { tag: "Rejected", reason: { tag: "UnknownComputation", computationId: pair.left } };
  const right = graph.computations.get(pair.right);
  if (!right) return { tag: "Rejected", reason: { tag: "UnknownComputation", computationId: pair.right } };
  return applied(Object.freeze({
    pair,
    verdict: permissionFor(left, right),
    graphRevision: graph.revision,
    semantics: graph.semantics,
    leftReadPlaces: left.readPlaces,
    leftWritePlaces: left.writePlaces,
    rightReadPlaces: right.readPlaces,
    rightWritePlaces: right.writePlaces,
  }));
}

const sameSemantics = (left: SemanticsIdentity, right: SemanticsIdentity): boolean =>
  left.identifier === right.identifier && left.revision === right.revision;

export function validateOrderPermission(permission: OrderPermission, graph: PermissionGraph): Outcome<OrderPermission, StalePermission | SemanticsMismatch | OrderedComputation, never, never> {
  if (permission.graphRevision !== graph.revision) {
    return { tag: "Rejected", reason: { tag: "StalePermission", permissionRevision: permission.graphRevision, graphRevision: graph.revision } };
  }
  if (!sameSemantics(permission.semantics, graph.semantics)) {
    return { tag: "Rejected", reason: { tag: "SemanticsMismatch", expected: graph.semantics, actual: permission.semantics } };
  }
  if (permission.verdict === "Ordered") {
    return { tag: "Rejected", reason: { tag: "OrderedComputation" } };
  }
  return applied(permission);
}

export function footprintResourceKey(resource: ResourceId): Place {
  return `${resource.kind}:${resource.name}`;
}

export function checkFootprint(computationId: ComputationId, declared: ComputationPlaces, actual: ActualFootprint | null): Outcome<ActualFootprint, FootprintUnderReport | FootprintUnknown, never, never> {
  if (actual === null) {
    return { tag: "Rejected", reason: { tag: "FootprintUnknown", computationId, detail: "actual footprint not observed" } };
  }
  const missingReads = actual.reads.filter(place => !declared.readPlaces.has(place));
  const missingWrites = actual.writes.filter(place => !declared.writePlaces.has(place));
  if (missingReads.length > 0 || missingWrites.length > 0) {
    return { tag: "Rejected", reason: { tag: "FootprintUnderReport", computationId, missingReads, missingWrites } };
  }
  return applied(actual);
}

export function buildResidualReport(items: readonly ResidualItem[]): ResidualReport {
  return Object.freeze({
    measured: items.filter(item => item.status === "measured"),
    unanalyzable: items.filter(item => item.status === "unanalyzable"),
  });
}

const updateOutcomeFailure = (outcome: Exclude<Outcome<readonly [unknown, Store<unknown>], unknown, unknown, ValueFailure>, { readonly tag: "Applied" }>): UpdateOutcomeFailure =>
  ({ tag: "UpdateOutcomeFailure", outcome });

const resourceKey = (resource: ResourceId): string => `${resource.kind}:${resource.name}`;

type PairApplyResult<A> =
  | { readonly tag: "Applied"; readonly value: StoreSnapshot<A> }
  | { readonly tag: "Rejected"; readonly reason: PairFailure };

const applySnapshotCommand = <A>(snapshot: StoreSnapshot<A>, command: Command<A>): Outcome<StoreSnapshot<A>, UpdateOutcomeFailure, never, never> => {
  const store = snapshot.stores.get(resourceKey(command.basis.resource));
  if (!store) {
    return { tag: "Rejected", reason: updateOutcomeFailure({ tag: "Rejected", reason: { tag: "UnknownResource", resource: command.basis.resource } }) };
  }
  const result = applyStore(store, command);
  if (result.tag !== "Applied") {
    return { tag: "Rejected", reason: updateOutcomeFailure(result) };
  }
  const stores = new Map(snapshot.stores);
  stores.set(resourceKey(command.basis.resource), result.value[1]);
  return applied(Object.freeze({ stores }));
};

const applySnapshotOrder = <A>(snapshot: StoreSnapshot<A>, first: ComputationCommand<A>, firstSide: "left" | "right", second: ComputationCommand<A>, secondSide: "left" | "right"): PairApplyResult<A> => {
  const afterFirst = applySnapshotCommand(snapshot, first.command);
  if (afterFirst.tag !== "Applied") {
    const rejected = afterFirst as Rejected<UpdateOutcomeFailure>;
    return { tag: "Rejected", reason: { failingCommand: firstSide, position: 0, failure: rejected.reason } };
  }
  const afterSecond = applySnapshotCommand(afterFirst.value, second.command);
  if (afterSecond.tag !== "Applied") {
    const rejected = afterSecond as Rejected<UpdateOutcomeFailure>;
    return { tag: "Rejected", reason: { failingCommand: secondSide, position: 1, failure: rejected.reason } };
  }
  return { tag: "Applied", value: afterSecond.value };
};

const equalSnapshots = <A>(left: StoreSnapshot<A>, right: StoreSnapshot<A>): boolean => {
  if (left.stores.size !== right.stores.size) return false;
  for (const [resource, leftStore] of left.stores) {
    const rightStore = right.stores.get(resource);
    if (!rightStore) return false;
    const leftEntries = storeEntries(leftStore);
    const rightEntries = storeEntries(rightStore);
    if (leftEntries.length !== rightEntries.length) return false;
    for (let index = 0; index < leftEntries.length; index += 1) {
      const leftEntry = leftEntries[index];
      const rightEntry = rightEntries[index];
      if (!rightEntry || leftEntry.revision.value !== rightEntry.revision.value || !Object.is(leftEntry.payload, rightEntry.payload)) return false;
    }
  }
  return true;
};

const projectSnapshot = <A, P>(snapshot: StoreSnapshot<A>, project: Projection<A, P>): Outcome<P, ProjectionFailure, never, never> => {
  try {
    const result = project(snapshot);
    if (result.tag === "Applied") return applied(result.value);
    return { tag: "Rejected", reason: { tag: "ProjectionFailure", failure: result } };
  } catch (failure) {
    return { tag: "Rejected", reason: { tag: "ProjectionFailure", failure } };
  }
};

const equivalentField = (verdict: EquivalenceVerdict, detail?: string): EquivalenceField =>
  Object.freeze(detail === undefined ? { verdict } : { verdict, detail });

const outcomeDetailTag = (outcome: UpdateOutcomeFailure["outcome"]): unknown => {
  if (outcome.tag === "Rejected") {
    const reason = outcome.reason;
    return typeof reason === "object" && reason !== null && "tag" in reason ? (reason as { readonly tag: unknown }).tag : reason;
  }
  if (outcome.tag === "Conflicted") {
    const conflict = outcome.conflict;
    return typeof conflict === "object" && conflict !== null && "tag" in conflict ? (conflict as { readonly tag: unknown }).tag : conflict;
  }
  const failure = outcome.failure;
  return typeof failure === "object" && failure !== null && "tag" in failure ? (failure as { readonly tag: unknown }).tag : failure;
};

const samePairFailure = (left: PairFailure, right: PairFailure): boolean =>
  left.failingCommand === right.failingCommand
  && left.failure.tag === right.failure.tag
  && left.failure.outcome.tag === right.failure.outcome.tag
  && Object.is(outcomeDetailTag(left.failure.outcome), outcomeDetailTag(right.failure.outcome));

const equalEffectTrace = (left: readonly EffectRecord[], right: readonly EffectRecord[]): boolean => {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index].computationId !== right[index].computationId || left[index].effect !== right[index].effect) return false;
  }
  return true;
};

export function verifyOrderEquivalence<A, P>(input: VerifyOrderEquivalenceInput<A, P>): Outcome<OrderEquivalenceSemantics<A, P>, OrderFreedomFailure, never, never> {
  const pair: ComputationPair = { left: input.commands.left.computationId, right: input.commands.right.computationId };
  const issued = issueOrderPermission(input.graph, pair);
  if (issued.tag !== "Applied") return issued;
  const permission = validateOrderPermission(issued.value, input.graph);
  if (permission.tag !== "Applied") return permission;
  const leftInfo = input.graph.computations.get(pair.left);
  const rightInfo = input.graph.computations.get(pair.right);
  if (!leftInfo || !rightInfo) {
    return { tag: "Rejected", reason: { tag: "UnknownComputation", computationId: leftInfo ? pair.right : pair.left } };
  }
  if (leftInfo.effectClass === "OrderedEffect") {
    return { tag: "Rejected", reason: { tag: "EffectNotRepeatable", computationId: pair.left } };
  }
  if (rightInfo.effectClass === "OrderedEffect") {
    return { tag: "Rejected", reason: { tag: "EffectNotRepeatable", computationId: pair.right } };
  }
  const leftWriteCheck = checkFootprint(pair.left, { readPlaces: permission.value.leftReadPlaces, writePlaces: permission.value.leftWritePlaces }, { reads: [], writes: [footprintResourceKey(input.commands.left.command.basis.resource)] });
  if (leftWriteCheck.tag !== "Applied") return leftWriteCheck;
  const rightWriteCheck = checkFootprint(pair.right, { readPlaces: permission.value.rightReadPlaces, writePlaces: permission.value.rightWritePlaces }, { reads: [], writes: [footprintResourceKey(input.commands.right.command.basis.resource)] });
  if (rightWriteCheck.tag !== "Applied") return rightWriteCheck;
  if (input.actualFootprints !== undefined) {
    const leftCheck = checkFootprint(pair.left, { readPlaces: permission.value.leftReadPlaces, writePlaces: permission.value.leftWritePlaces }, input.actualFootprints.left);
    if (leftCheck.tag !== "Applied") return leftCheck;
    const rightCheck = checkFootprint(pair.right, { readPlaces: permission.value.rightReadPlaces, writePlaces: permission.value.rightWritePlaces }, input.actualFootprints.right);
    if (rightCheck.tag !== "Applied") return rightCheck;
  }
  const recorder = input.effectTrace;
  const leftMark = recorder ? recorder.entries().length : 0;
  const leftThenRight = applySnapshotOrder(input.storeSnapshot, input.commands.left, "left", input.commands.right, "right");
  const leftTrace = recorder ? recorder.entries().slice(leftMark) : [];
  const rightMark = recorder ? recorder.entries().length : 0;
  const rightThenLeft = applySnapshotOrder(input.storeSnapshot, input.commands.right, "right", input.commands.left, "left");
  const rightTrace = recorder ? recorder.entries().slice(rightMark) : [];
  if (leftThenRight.tag !== "Applied" || rightThenLeft.tag !== "Applied") {
    const leftFailed = leftThenRight.tag !== "Applied";
    const rightFailed = rightThenLeft.tag !== "Applied";
    const leftFailure = leftFailed ? leftThenRight.reason : undefined;
    const rightFailure = rightFailed ? rightThenLeft.reason : undefined;
    const sameFailure = leftFailure !== undefined && rightFailure !== undefined && samePairFailure(leftFailure, rightFailure);
    const failureField: EquivalenceField = sameFailure
      ? equivalentField("Equivalent")
      : equivalentField("Divergent", leftFailed && rightFailed ? "failure subject or tag differs" : leftFailed ? "only left-then-right failed" : "only right-then-left failed");
    const report: OrderEquivalenceReport = Object.freeze({
      value: equivalentField("NotEvaluated", "no final snapshot on a failing order"),
      failure: failureField,
      trace: equivalentField("NotEvaluated", "no complete trace on a failing order"),
    });
    if (sameFailure) {
      return {
        tag: "Rejected",
        reason: Object.freeze({
          tag: "UpdateOutcomeFailure",
          outcome: leftFailure.failure.outcome,
          report,
          leftFailure,
          rightFailure,
        }),
      };
    }
    return {
      tag: "Rejected",
      reason: Object.freeze({
        tag: "OrderIndependenceMismatch",
        dimension: "failure",
        report,
        leftFailure,
        rightFailure,
      }),
    };
  }
  const valueField: EquivalenceField = equalSnapshots(leftThenRight.value, rightThenLeft.value)
    ? equivalentField("Equivalent")
    : equivalentField("Divergent", "final snapshots differ");
  const leftProjection = projectSnapshot(leftThenRight.value, input.project);
  if (leftProjection.tag !== "Applied") return leftProjection;
  const rightProjection = projectSnapshot(rightThenLeft.value, input.project);
  if (rightProjection.tag !== "Applied") return rightProjection;
  if (!Object.is(leftProjection.value, rightProjection.value)) {
    const report: OrderEquivalenceReport = Object.freeze({
      value: equivalentField("Divergent", "projections differ"),
      failure: equivalentField("Equivalent"),
      trace: equivalentField("Equivalent"),
    });
    return { tag: "Rejected", reason: { tag: "OrderIndependenceMismatch", dimension: "value", report } };
  }
  const traceField: EquivalenceField = equalEffectTrace(leftTrace, rightTrace)
    ? equivalentField("Equivalent")
    : equivalentField("Divergent", "effect traces differ");
  const report: OrderEquivalenceReport = Object.freeze({
    value: valueField,
    failure: equivalentField("Equivalent"),
    trace: traceField,
  });
  if (valueField.verdict === "Divergent") {
    return { tag: "Rejected", reason: { tag: "OrderIndependenceMismatch", dimension: "value", report } };
  }
  if (traceField.verdict === "Divergent") {
    return { tag: "Rejected", reason: { tag: "OrderIndependenceMismatch", dimension: "trace", report } };
  }
  return applied(Object.freeze({
    permission: permission.value,
    report,
    orderIndependence: Object.freeze({
      leftThenRight: leftThenRight.value,
      rightThenLeft: rightThenLeft.value,
      leftProjection: leftProjection.value,
      rightProjection: rightProjection.value,
    }),
  }));
}

export type AsyncRequestCompletionReceiver<A> = (observed: AdapterResult<AdapterSignal<A>, AdapterFailure>) => void;

export interface AsyncRequestAdapter<A> {
  issue(command: Extract<AdapterCommand, { readonly tag: "startCommand" }>, receiveCompletion: AsyncRequestCompletionReceiver<A>): AdapterResult<AdapterSignal<A>, AdapterFailure>;
  cancel(command: Extract<AdapterCommand, { readonly tag: "cancelCommand" }>): AdapterResult<AdapterSignal<A>, AdapterFailure>;
}

export type ReadSetResourcePair = readonly [ResourceId, ResourceId];

export type ReadSetAcquisition<B> = Readonly<{
  readonly resources: ReadSetResourcePair;
  readonly observations: readonly [
    Observation<B>,
    Observation<B>,
  ];
}>;

export type ReadSetHandoff<B> = Readonly<{
  readonly reads: readonly [Basis, Basis];
  readonly proposal: Command<B>;
}>;

export type ReadSetMalformed = Readonly<{
  readonly tag: "MalformedReadSet";
  readonly failingOperation: "readSetValidation";
  readonly readIndex: null;
  readonly reason: "ReadCountNotTwo" | "DuplicateResource" | "ProposalResourceMismatch";
  readonly actualReadCount: number;
  readonly resources: readonly ResourceId[];
  readonly proposalResource?: ResourceId;
  readonly violatedCondition: string;
}>;

export type ReadSetRevisionMismatch = Readonly<{
  readonly tag: "ReadSetRevisionMismatch";
  readonly failingOperation: "readSetComparison";
  readonly readIndex: 0 | 1;
  readonly resource: ResourceId;
  readonly observedRevision: Revision;
  readonly currentRevision: Revision;
  readonly contributingFailures: readonly ReadSetRevisionMismatch[];
}>;

export type ReadSetComparison<B> = Outcome<
  ReadSetHandoff<B>,
  ReadSetMalformed | UnknownResource,
  ReadSetRevisionMismatch,
  ValueFailure
>;

export type ReadSetAdoption<B> = Readonly<{
  readonly handoff: ReadSetHandoff<B>;
  readonly proposal: Command<B>;
  readonly value: B;
  readonly store: Store<B>;
}>;

export type ReadSetAdoptionProvenance<B, F> = Readonly<{
  readonly failingOperation: "adoptReadSet";
  readonly phase: "readSetValidation" | "readSetComparison" | "applyStore";
  readonly handoff: ReadSetHandoff<B>;
  readonly cause: F;
}>;

export type ReadSetAdoptionRejected<B> = Readonly<{
  readonly tag: "ReadSetAdoptionRejected";
  readonly provenance: ReadSetAdoptionProvenance<B, ReadSetMalformed | UnknownResource>;
}>;

export type ReadSetAdoptionConflicted<B> = Readonly<{
  readonly tag: "ReadSetAdoptionConflicted";
  readonly provenance: ReadSetAdoptionProvenance<B, ReadSetRevisionMismatch | StaleBasis>;
}>;

export type ReadSetAdoptionBoundaryFailed<B> = Readonly<{
  readonly tag: "ReadSetAdoptionBoundaryFailed";
  readonly provenance: ReadSetAdoptionProvenance<B, ValueFailure>;
}>;

export type ReadSetAdoptionResult<B> = Outcome<
  ReadSetAdoption<B>,
  ReadSetAdoptionRejected<B>,
  ReadSetAdoptionConflicted<B>,
  ReadSetAdoptionBoundaryFailed<B>
>;

export type ReadSetAdoptionNonApplied<B> =
  | ReadSetAdoptionRejected<B>
  | ReadSetAdoptionConflicted<B>
  | ReadSetAdoptionBoundaryFailed<B>;

export type CompletionMapper<A, B> = (
  observation: Observation<A>,
  signal: Extract<AdapterSignal<A>, { readonly tag: "completed" }>,
  readSetAcquisition: ReadSetAcquisition<B>,
) => Outcome<Command<B>, unknown, unknown, unknown>;

export type DuplicateSubmissionRule = "reject" | "join" | "independent";

export type TerminalOutcome<A, B> =
  | SubmitResult
  | StartDecisionResult
  | StartObservationResult
  | CompleteReactiveRequestResult<A, B>
  | CancelDecisionResult
  | { readonly tag: "joined"; readonly identity: RequestIdentity };

export type TerminalRequestResult<A, B> = Readonly<{
  readonly identity: RequestIdentity;
  readonly handle: ExecutionHandle | undefined;
  readonly outcome: TerminalOutcome<A, B>;
}>;

export type TerminalReceiver<A, B> = (result: TerminalRequestResult<A, B>) => void;

export type DeliveryFailure =
  | { readonly tag: "OrphanCompletion"; readonly identity: RequestIdentity; readonly reason: "start-failed" | "duplicate" | "foreign-runtime"; readonly detail: string }
  | { readonly tag: "ReceiverFailure"; readonly identity: RequestIdentity; readonly error: unknown }
  | { readonly tag: "DeliveryCapacityExceeded"; readonly identity: RequestIdentity }
  | { readonly tag: "RetainedResultDropped"; readonly identity: RequestIdentity };

export interface AsyncRequest<A, B> {
  readonly lifecycle: StoreSignal<RequestProgressionSnapshot>;
  readonly store: StoreSignal<Store<B>>;
  readonly observation: Observation<A>;
  readonly readSetResources: ReadSetResourcePair;
  readonly readSetAcquisition: ReadSetAcquisition<B>;
  readonly mapCompletion: CompletionMapper<A, B>;
  readonly adapter: AsyncRequestAdapter<A>;
  readonly onDuplicate?: DuplicateSubmissionRule;
  readonly receiver?: TerminalReceiver<A, B>;
}

export interface StartReactiveRequestInput {
  readonly accepted: Parameters<typeof decideStart>[1];
  readonly selection: CostSelection;
}

export interface CompleteReactiveRequestInput<A> {
  readonly running: Running;
  readonly observed: AdapterResult<AdapterSignal<A>, AdapterFailure>;
}

export interface CancelReactiveRequestInput {
  readonly identity: RequestIdentity;
}

export type AsyncRequestStoreFailure<B> =
  | { readonly tag: "mapperFailure"; readonly lifecycle: RequestProgressionSnapshot; readonly store: Store<B>; readonly failure: unknown }
  | { readonly tag: "storeRejected"; readonly lifecycle: RequestProgressionSnapshot; readonly store: Store<B>; readonly reason: UnknownResource }
  | { readonly tag: "storeConflicted"; readonly lifecycle: RequestProgressionSnapshot; readonly store: Store<B>; readonly conflict: StaleBasis }
  | { readonly tag: "storeBoundaryFailed"; readonly lifecycle: RequestProgressionSnapshot; readonly store: Store<B> }
  | { readonly tag: "reconciliationFailure"; readonly lifecycle: RequestProgressionSnapshot; readonly store: Store<B>; readonly reconciliation: Reconciliation }
  | { readonly tag: "readSetAdoptionFailure"; readonly lifecycle: RequestProgressionSnapshot; readonly store: Store<B>; readonly result: ReadSetAdoptionNonApplied<B> };

export type CompleteReactiveRequestResult<A, B> = CompletionObservationResult<A> | AsyncRequestStoreFailure<B>;
export type CancelReactiveRequestResult<A, B> = CancelDecisionResult | CompleteReactiveRequestResult<A, B>;

const sameResourceId = (left: ResourceId, right: ResourceId): boolean =>
  left.kind === right.kind && left.name === right.name;

const malformedReadSet = (
  reason: ReadSetMalformed["reason"],
  actualReadCount: number,
  resources: readonly ResourceId[],
  violatedCondition: string,
  proposalResource?: ResourceId,
): ReadSetMalformed => Object.freeze({
  tag: "MalformedReadSet",
  failingOperation: "readSetValidation",
  readIndex: null,
  reason,
  actualReadCount,
  resources,
  proposalResource,
  violatedCondition,
});

export function acquireReadSet<B>(
  store: Store<B>,
  readSetResources: ReadSetResourcePair,
): Outcome<ReadSetAcquisition<B>, UnknownResource, never, never> {
  const first = observe(store, readSetResources[0]);
  if (first.tag === "Unknown") return Object.freeze({ tag: "Rejected", reason: first.unknown });
  const second = observe(store, readSetResources[1]);
  if (second.tag === "Unknown") return Object.freeze({ tag: "Rejected", reason: second.unknown });
  const observations: [Observation<B>, Observation<B>] = [
    Object.freeze({
      payload: first.payload,
      basis: Object.freeze({ resource: readSetResources[0], revision: first.revision }),
      observedAt: 0n,
    }),
    Object.freeze({
      payload: second.payload,
      basis: Object.freeze({ resource: readSetResources[1], revision: second.revision }),
      observedAt: 0n,
    }),
  ];
  return Object.freeze({
    tag: "Applied",
    value: Object.freeze({
      resources: readSetResources,
      observations,
    }),
  });
}

export function createReadSetHandoff<B>(
  acquisition: ReadSetAcquisition<B>,
  proposal: Command<B>,
): ReadSetHandoff<B> {
  return Object.freeze({
    reads: [acquisition.observations[0].basis, acquisition.observations[1].basis],
    proposal,
  });
}

export function compareReadSet<B>(
  store: Store<B>,
  handoff: ReadSetHandoff<B>,
): ReadSetComparison<B> {
  let reads: readonly Basis[];
  let proposal: Command<B>;
  try {
    reads = handoff.reads;
    proposal = handoff.proposal;
  } catch (error) {
    return Object.freeze({
      tag: "BoundaryFailed",
      failure: valueFailure(
        "ValueAccessFailed",
        "readSetValidation",
        [],
        "read set handoff fields must be readable data",
        error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      ),
    });
  }
  const resources = reads.map(read => read.resource);
  if (reads.length !== 2) {
    return Object.freeze({
      tag: "Rejected",
      reason: malformedReadSet("ReadCountNotTwo", reads.length, resources, "a read set contains exactly two ordered reads"),
    });
  }
  if (sameResourceId(reads[0].resource, reads[1].resource)) {
    return Object.freeze({
      tag: "Rejected",
      reason: malformedReadSet("DuplicateResource", 2, resources, "a read set contains two distinct (kind, name) resources"),
    });
  }
  if (!sameResourceId(proposal.basis.resource, reads[0].resource)) {
    return Object.freeze({
      tag: "Rejected",
      reason: malformedReadSet("ProposalResourceMismatch", 2, resources, "the proposal basis resource is the first read resource", proposal.basis.resource),
    });
  }
  const mismatches: ReadSetRevisionMismatch[] = [];
  try {
    for (let index = 0; index < 2; index += 1) {
      const found = observe(store, reads[index].resource);
      if (found.tag === "Unknown") return Object.freeze({ tag: "Rejected", reason: found.unknown });
      if (found.revision.value !== reads[index].revision.value) {
        mismatches.push(Object.freeze({
          tag: "ReadSetRevisionMismatch",
          failingOperation: "readSetComparison",
          readIndex: index as 0 | 1,
          resource: reads[index].resource,
          observedRevision: reads[index].revision,
          currentRevision: found.revision,
          contributingFailures: [],
        }));
      }
    }
  } catch (error) {
    return Object.freeze({
      tag: "BoundaryFailed",
      failure: valueFailure(
        "ValueAccessFailed",
        "readSetComparison",
        [],
        "read set comparison requires an owned Store and readable reads",
        error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      ),
    });
  }
  if (mismatches.length > 0) {
    const first = mismatches[0];
    return Object.freeze({
      tag: "Conflicted",
      conflict: Object.freeze({ ...first, contributingFailures: Object.freeze(mismatches.slice(1)) }),
    });
  }
  return Object.freeze({ tag: "Applied", value: handoff });
}

export function adoptReadSet<B>(
  store: Store<B>,
  handoff: ReadSetHandoff<B>,
): ReadSetAdoptionResult<B> {
  const provenance = <F>(phase: ReadSetAdoptionProvenance<B, F>["phase"], cause: F): ReadSetAdoptionProvenance<B, F> =>
    Object.freeze({ failingOperation: "adoptReadSet", phase, handoff, cause });
  const comparison = compareReadSet(store, handoff);
  if (comparison.tag === "Rejected") {
    return Object.freeze({
      tag: "Rejected",
      reason: Object.freeze({
        tag: "ReadSetAdoptionRejected",
        provenance: provenance(comparison.reason.tag === "MalformedReadSet" ? "readSetValidation" : "readSetComparison", comparison.reason),
      }),
    });
  }
  if (comparison.tag === "Conflicted") {
    return Object.freeze({
      tag: "Conflicted",
      conflict: Object.freeze({
        tag: "ReadSetAdoptionConflicted",
        provenance: provenance("readSetComparison", comparison.conflict),
      }),
    });
  }
  if (comparison.tag === "BoundaryFailed") {
    return Object.freeze({
      tag: "BoundaryFailed",
      failure: Object.freeze({
        tag: "ReadSetAdoptionBoundaryFailed",
        provenance: provenance("readSetComparison", comparison.failure),
      }),
    });
  }
  const stored = applyStore(store, handoff.proposal);
  if (stored.tag === "Rejected") {
    return Object.freeze({
      tag: "Rejected",
      reason: Object.freeze({
        tag: "ReadSetAdoptionRejected",
        provenance: provenance("applyStore", stored.reason),
      }),
    });
  }
  if (stored.tag === "Conflicted") {
    return Object.freeze({
      tag: "Conflicted",
      conflict: Object.freeze({
        tag: "ReadSetAdoptionConflicted",
        provenance: provenance("applyStore", stored.conflict),
      }),
    });
  }
  if (stored.tag === "BoundaryFailed") {
    return Object.freeze({
      tag: "BoundaryFailed",
      failure: Object.freeze({
        tag: "ReadSetAdoptionBoundaryFailed",
        provenance: provenance("applyStore", stored.failure),
      }),
    });
  }
  return Object.freeze({
    tag: "Applied",
    value: Object.freeze({
      handoff,
      proposal: handoff.proposal,
      value: stored.value[0],
      store: stored.value[1],
    }),
  });
}

const storeFailure = <B>(
  tag: AsyncRequestStoreFailure<B>["tag"],
  lifecycle: RequestProgressionSnapshot,
  store: Store<B>,
  detail: Record<string, unknown> = {},
): AsyncRequestStoreFailure<B> => Object.freeze({ tag, lifecycle, store, ...detail } as AsyncRequestStoreFailure<B>);

const MAX_DELIVERY_PENDING = 64;
const MAX_RETAINED_RESULTS = 64;
const deliveryDiagnostics: DeliveryFailure[] = [];
const retainedResults: TerminalRequestResult<unknown, unknown>[] = [];

interface TrackedRequest {
  readonly owner: Owner | undefined;
  readonly receiver: TerminalReceiver<never, never> | undefined;
  running: Running | undefined;
  independentCount: number;
  ownerCancelRegistered: boolean;
  readonly pendingCompletions: unknown[];
}

type IdentityMap = Map<string, Map<string, Map<bigint, TrackedRequest>>>;

const trackedByRequest = new WeakMap<object, TrackedRequest>();
const trackedByStore = new WeakMap<StoreSignal<unknown>, IdentityMap>();

const getTrackedByIdentity = (store: StoreSignal<unknown>, identity: RequestIdentity): TrackedRequest | undefined =>
  trackedByStore.get(store)?.get(identity.kind)?.get(identity.provenance)?.get(identity.revision);

const setTrackedByIdentity = (store: StoreSignal<unknown>, identity: RequestIdentity, tracked: TrackedRequest): void => {
  let byKind = trackedByStore.get(store);
  if (!byKind) {
    byKind = new Map();
    trackedByStore.set(store, byKind);
  }
  let byProvenance = byKind.get(identity.kind);
  if (!byProvenance) {
    byProvenance = new Map();
    byKind.set(identity.kind, byProvenance);
  }
  let byRevision = byProvenance.get(identity.provenance);
  if (!byRevision) {
    byRevision = new Map();
    byProvenance.set(identity.provenance, byRevision);
  }
  byRevision.set(identity.revision, tracked);
};

const deleteTrackedByIdentity = (store: StoreSignal<unknown>, identity: RequestIdentity, expected: TrackedRequest): void => {
  const byKind = trackedByStore.get(store);
  const byProvenance = byKind?.get(identity.kind);
  const byRevision = byProvenance?.get(identity.provenance);
  if (!byRevision || byRevision.get(identity.revision) !== expected) return;
  byRevision.delete(identity.revision);
  if (byRevision.size === 0) byProvenance?.delete(identity.provenance);
  if (byProvenance && byProvenance.size === 0) byKind?.delete(identity.kind);
  if (byKind && byKind.size === 0) trackedByStore.delete(store);
};

const sameIdentity = (left: RequestIdentity, right: RequestIdentity): boolean =>
  left.kind === right.kind && left.provenance === right.provenance && left.revision === right.revision;

const ensureTracked = <A, B>(request: AsyncRequest<A, B>): TrackedRequest => {
  let tracked = trackedByRequest.get(request);
  if (!tracked) {
    tracked = {
      owner: activeOwner,
      receiver: request.receiver as TrackedRequest["receiver"],
      running: undefined,
      independentCount: 0,
      ownerCancelRegistered: false,
      pendingCompletions: [],
    };
    trackedByRequest.set(request, tracked);
  }
  if (tracked.owner && !tracked.ownerCancelRegistered) {
    tracked.ownerCancelRegistered = true;
    const bound = tracked;
    onCleanup(() => {
      if (bound.running) cancelReactiveRequest(request, { identity: bound.running.identity });
    });
  }
  return tracked;
};

export function recordDeliveryFailure(failure: DeliveryFailure): void {
  deliveryDiagnostics.push(failure);
  if (deliveryDiagnostics.length > MAX_DIAGNOSTICS) deliveryDiagnostics.splice(0, deliveryDiagnostics.length - MAX_DIAGNOSTICS);
}
export function drainDeliveryDiagnostics(): readonly DeliveryFailure[] {
  return deliveryDiagnostics.splice(0);
}
export function drainRequestResults(): readonly TerminalRequestResult<unknown, unknown>[] {
  return retainedResults.splice(0);
}

const retainResult = (result: TerminalRequestResult<unknown, unknown>): void => {
  retainedResults.push(result);
  if (retainedResults.length > MAX_RETAINED_RESULTS) {
    const dropped = retainedResults.shift();
    if (dropped) recordDeliveryFailure({ tag: "RetainedResultDropped", identity: dropped.identity });
  }
};

const deliverTerminal = <A, B>(request: AsyncRequest<A, B>, identity: RequestIdentity, handle: ExecutionHandle | undefined, outcome: TerminalOutcome<A, B>): void => {
  const tracked = trackedByRequest.get(request);
  const owner = tracked ? tracked.owner : activeOwner;
  const receiver = (tracked?.receiver ?? request.receiver) as TerminalReceiver<A, B> | undefined;
  if (outcome.tag !== "joined" && tracked) deleteTrackedByIdentity(request.store as StoreSignal<unknown>, identity, tracked);
  const result = Object.freeze({ identity, handle, outcome }) as TerminalRequestResult<A, B>;
  if (!receiver || (owner && owner.state !== "alive")) {
    retainResult(result as TerminalRequestResult<unknown, unknown>);
    return;
  }
  try {
    receiver(result);
  } catch (error) {
    recordDeliveryFailure({ tag: "ReceiverFailure", identity, error });
    retainResult(result as TerminalRequestResult<unknown, unknown>);
  }
};

const completionIdentity = <A>(completion: AdapterResult<AdapterSignal<A>, AdapterFailure>): RequestIdentity =>
  completion.tag === "appliedSignal" ? completion.signal.identity : completion.failure.identity;

export function submitReactiveRequest<A, B>(request: AsyncRequest<A, B>, input: RequestInput): SubmitResult {
  const tracked = ensureTracked(request);
  const storeKey = request.store as StoreSignal<unknown>;
  const duplicateRejection = (): SubmitResult => Object.freeze({
    tag: "submitRejected",
    snapshot: request.lifecycle[0](),
    failure: Object.freeze({ tag: "duplicateIdentity" as const, identity: input.identity }),
  });
  const deriveInput = (): RequestInput => {
    tracked.independentCount += 1;
    const derived = Object.freeze({ ...input.identity, provenance: `${input.identity.provenance}#${tracked.independentCount}` });
    return Object.freeze({ ...input, identity: derived, permission: Object.freeze({ ...input.permission, identity: derived }) });
  };
  const prior = getTrackedByIdentity(storeKey, input.identity);
  if (prior && prior !== tracked) {
    const rule = request.onDuplicate ?? "reject";
    if (rule === "join") {
      const result = duplicateRejection();
      deliverTerminal(request, input.identity, undefined, Object.freeze({ tag: "joined" as const, identity: input.identity }));
      return result;
    }
    if (rule === "reject") {
      const result = duplicateRejection();
      deliverTerminal(request, input.identity, undefined, result);
      return result;
    }
  }
  const effective = prior && prior !== tracked && request.onDuplicate === "independent" ? deriveInput() : input;
  const result = submit(request.lifecycle[0](), effective);
  request.lifecycle[1](result.snapshot);
  if (result.tag === "accepted") {
    setTrackedByIdentity(storeKey, result.accepted.identity, tracked);
    return result;
  }
  if (result.failure.tag === "duplicateIdentity" && request.onDuplicate === "join") {
    deliverTerminal(request, input.identity, undefined, Object.freeze({ tag: "joined" as const, identity: input.identity }));
    return result;
  }
  if (result.failure.tag === "duplicateIdentity" && request.onDuplicate === "independent") {
    const resubmitted = submit(request.lifecycle[0](), deriveInput());
    request.lifecycle[1](resubmitted.snapshot);
    if (resubmitted.tag === "accepted") {
      setTrackedByIdentity(storeKey, resubmitted.accepted.identity, tracked);
      return resubmitted;
    }
    deliverTerminal(request, resubmitted.failure.tag === "duplicateIdentity" ? resubmitted.failure.identity : input.identity, undefined, resubmitted);
    return resubmitted;
  }
  deliverTerminal(request, input.identity, undefined, result);
  return result;
}

export function startReactiveRequest<A, B>(request: AsyncRequest<A, B>, input: StartReactiveRequestInput): StartDecisionResult | StartObservationResult {
  const tracked = ensureTracked(request);
  const decision = decideStart(request.lifecycle[0](), input.accepted, input.selection);
  request.lifecycle[1](decision.snapshot);
  if (decision.tag !== "execute") {
    if (decision.tag === "rejected") deliverTerminal(request, input.accepted.identity, undefined, decision);
    return decision;
  }
  let startedRunning: Running | undefined;
  const buffer: AdapterResult<AdapterSignal<A>, AdapterFailure>[] = [];
  let capacityNoted = false;
  const receiveCompletion = (completion: AdapterResult<AdapterSignal<A>, AdapterFailure>): void => {
    if (startedRunning) {
      completeReactiveRequest(request, { running: startedRunning, observed: completion });
      return;
    }
    if (buffer.length >= MAX_DELIVERY_PENDING) {
      if (!capacityNoted) {
        capacityNoted = true;
        recordDeliveryFailure({ tag: "DeliveryCapacityExceeded", identity: completionIdentity(completion) });
      }
      const identity = completionIdentity(completion);
      deliverTerminal(request, identity, undefined, Object.freeze({
        tag: "failed" as const,
        snapshot: request.lifecycle[0](),
        failure: Object.freeze({ tag: "completionAdapterFailureObserved" as const, identity, detail: "delivery capacity exceeded" }),
      }));
      return;
    }
    buffer.push(completion);
  };
  const observed = request.adapter.issue(decision.command as Extract<AdapterCommand, { readonly tag: "startCommand" }>, receiveCompletion);
  const applied = applyStartObservation(decision.snapshot, decision.starting, observed);
  request.lifecycle[1](applied.snapshot);
  if (applied.tag === "publishing") {
    startedRunning = applied.running;
    tracked.running = applied.running;
    for (const completion of buffer) completeReactiveRequest(request, { running: applied.running, observed: completion });
  } else {
    for (const completion of buffer) {
      recordDeliveryFailure({ tag: "OrphanCompletion", identity: completionIdentity(completion), reason: "start-failed", detail: "completion arrived before a failed start observation" });
    }
    deliverTerminal(request, decision.starting.identity, undefined, applied);
  }
  return applied;
}

export function completeReactiveRequest<A, B>(request: AsyncRequest<A, B>, input: CompleteReactiveRequestInput<A>): CompleteReactiveRequestResult<A, B> {
  const progression = applyCompletionObservation(request.lifecycle[0](), input.running, input.observed);
  request.lifecycle[1](progression.snapshot);
  const tracked = trackedByRequest.get(request);
  if (
    tracked?.running
    && sameIdentity(tracked.running.identity, input.running.identity)
    && tracked.running.handle.value === input.running.handle.value
  ) {
    tracked.running = undefined;
  }
  const deliver = (outcome: CompleteReactiveRequestResult<A, B>): CompleteReactiveRequestResult<A, B> => {
    deliverTerminal(request, input.running.identity, input.running.handle, outcome);
    return outcome;
  };
  if (progression.tag !== "applied") return deliver(progression);
  const signal = input.observed.tag === "appliedSignal" && input.observed.signal.tag === "completed" ? input.observed.signal : undefined;
  if (!signal) return deliver(progression);
  const store = request.store[0]();
  let mapped: Outcome<Command<B>, unknown, unknown, unknown>;
  try {
    mapped = request.mapCompletion(request.observation, signal, request.readSetAcquisition);
  } catch (failure) {
    return deliver(storeFailure("mapperFailure", progression.snapshot, store, { failure }));
  }
  if (mapped.tag !== "Applied") return deliver(storeFailure("mapperFailure", progression.snapshot, store, { failure: mapped }));
  const handoff = createReadSetHandoff(request.readSetAcquisition, mapped.value);
  const adoption = adoptReadSet(store, handoff);
  if (adoption.tag !== "Applied") {
    return deliver(storeFailure("readSetAdoptionFailure", progression.snapshot, store, { result: adoption }));
  }
  const successor = adoption.value.store;
  const reconciliation = reconcile([withBasis(mapped.value.basis)], worldOfStore(successor), 0n);
  if (!coherent(reconciliation)) return deliver(storeFailure("reconciliationFailure", progression.snapshot, store, { reconciliation }));
  request.store[1](successor);
  return deliver(progression);
}

export function cancelReactiveRequest<A, B>(request: AsyncRequest<A, B>, input: CancelReactiveRequestInput): CancelReactiveRequestResult<A, B> {
  const decision = decideCancel(request.lifecycle[0](), input.identity);
  request.lifecycle[1](decision.snapshot);
  if (decision.tag !== "cancelCommand") {
    deliverTerminal(request, input.identity, undefined, decision);
    return decision;
  }
  return completeReactiveRequest(request, { running: decision.running, observed: request.adapter.cancel(decision.command as Extract<AdapterCommand, { readonly tag: "cancelCommand" }>) });
}

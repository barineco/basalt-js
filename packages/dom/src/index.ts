import {
  networkEffect,
  commandOf,
  coherent,
  reconcile,
  withBasis,
  worldOfStore,
  type AdapterFailure,
  type AdapterResult,
  type AdapterSignal,
  type Basis,
  type BoundaryFailed,
  type ExecutionHandle,
  type Observation,
  type Outcome,
  type RequestIdentity,
  type ResourceId,
  type StaleBasis,
  type Store,
  type UnknownResource,
} from "necoherence";
import { FetchHttpAdapter } from "necoherence-http-adapter";
import {
  acquireReadSet,
  adoptReadSet,
  createContext,
  createEffect,
  createMemo,
  createReadSetHandoff,
  createRoot,
  getOwner,
  onCleanup,
  provideContext,
  recordDeliveryFailure,
  useContext,
  type AsyncRequestAdapter,
  type AsyncRequestCompletionReceiver,
  type Cleanup,
  type Context,
  type Owner,
  type ReadSetAcquisition,
  type ReadSetAdoptionBoundaryFailed,
  type ReadSetAdoptionConflicted,
  type ReadSetAdoptionRejected,
  type ReadSetMalformed,
  type ReadSetResourcePair,
  type StoreSignal,
} from "@barineco/basalt-reactive";

type DelegatedEventElement = Element & { [name: string]: unknown };

const delegatedEventListener = (name: string): EventListener => event => {
  for (let node = event.target as Element | null; node; node = node.parentElement) {
    const handler = (node as DelegatedEventElement)[`$$${name}`];
    if (typeof handler === "function") {
      const data = (node as DelegatedEventElement)[`$$${name}Data`];
      data !== undefined ? (handler as (...args: unknown[]) => void).call(node, data, event) : (handler as EventListener).call(node, event);
      return;
    }
  }
};

interface DelegatedListenerEntry { readonly listener: EventListener; refs: number; }
const delegatedEventListeners = new WeakMap<Document, Map<string, DelegatedListenerEntry>>();

const acquireDelegatedEventListener = (target: Document, name: string): Cleanup => {
  let listeners = delegatedEventListeners.get(target);
  if (!listeners) {
    listeners = new Map();
    delegatedEventListeners.set(target, listeners);
  }
  let entry = listeners.get(name);
  if (!entry) {
    entry = { listener: delegatedEventListener(name), refs: 0 };
    listeners.set(name, entry);
  }
  if (entry.refs === 0) target.addEventListener(name, entry.listener);
  entry.refs += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.refs -= 1;
    if (entry.refs === 0) {
      target.removeEventListener(name, entry.listener);
      listeners.delete(name);
    }
  };
};

const browserEventRuntimeFailure = <A>(operation: "eventValue" | "dispatchBrowserEvent", error: unknown): BoundaryFailed<BrowserEventFailure<A>> => Object.freeze({
  tag: "BoundaryFailed",
  failure: Object.freeze({
    tag: "BrowserEventRuntimeFailure",
    operation,
    cause: error instanceof Error ? error : new Error(String(error)),
  }),
});

export type DomResourceId = string;
export type DomJson = null | boolean | number | string | readonly DomJson[] | { readonly [key: string]: DomJson };
export type DomCommand =
  | { readonly tag: "SetText"; readonly resource: DomResourceId; readonly value: string }
  | { readonly tag: "AppendText"; readonly resource: DomResourceId; readonly value: string }
  | { readonly tag: "SetAttribute"; readonly resource: DomResourceId; readonly name: string; readonly value: string | null }
  | { readonly tag: "SetAttributeNS"; readonly resource: DomResourceId; readonly namespace: string; readonly name: string; readonly value: string | null }
  | { readonly tag: "SetProperty"; readonly resource: DomResourceId; readonly name: string; readonly value: unknown }
  | { readonly tag: "SetClassName"; readonly resource: DomResourceId; readonly value: string | null }
  | { readonly tag: "ToggleClass"; readonly resource: DomResourceId; readonly name: string; readonly enabled: boolean }
  | { readonly tag: "SetStyle"; readonly resource: DomResourceId; readonly cssText: string }
  | { readonly tag: "SetStyleProperty"; readonly resource: DomResourceId; readonly name: string; readonly value: string }
  | { readonly tag: "RemoveStyle"; readonly resource: DomResourceId; readonly name: string }
  | { readonly tag: "InsertNode"; readonly resource: DomResourceId; readonly node: DomResourceId; readonly marker: DomResourceId | null }
  | { readonly tag: "RemoveNode"; readonly resource: DomResourceId }
  | { readonly tag: "Listen"; readonly resource: DomResourceId; readonly name: string; readonly handler: string; readonly delegated: boolean; readonly capture?: boolean }
  | { readonly tag: "Unlisten"; readonly resource: DomResourceId; readonly name: string; readonly handler: string; readonly delegated: boolean; readonly capture?: boolean };
export type DomFailure =
  | { readonly tag: "DomFailure"; readonly message: string; readonly failedCommand?: DomCommand; readonly cause?: unknown }
  | { readonly tag: "DomNodeExternallyRemoved"; readonly resource: DomResourceId; readonly detail: string; readonly failedCommand?: DomCommand; readonly cause?: unknown }
  | { readonly tag: "DomProjectionUnavailable"; readonly operation: string; readonly cause?: unknown };
export type DomResult<A> = { readonly tag: "Applied"; readonly value: A } | { readonly tag: "Failed"; readonly failure: DomFailure };
export interface DomSequenceRecord { readonly index: number; readonly command: DomCommand; }
export interface DomSequenceResult { readonly applied: readonly DomSequenceRecord[]; readonly unapplied: readonly DomCommand[]; readonly failure?: DomFailure; }
export interface Browser { apply(command: DomCommand): DomResult<void>; applySequence(commands: readonly DomCommand[]): DomSequenceResult; cleanup(resource: DomResourceId): void; }
const applied = <A>(value: A): DomResult<A> => ({ tag: "Applied", value });
export const createDomResourceId = (value: string): DomResourceId => value;
export const projectDomCommand = (command: DomCommand): DomCommand => {
  switch (command.tag) {
    case "SetText": return Object.freeze({ tag: "SetText", resource: command.resource, value: command.value });
    case "AppendText": return Object.freeze({ tag: "AppendText", resource: command.resource, value: command.value });
    case "SetAttribute": return Object.freeze({ tag: "SetAttribute", resource: command.resource, name: command.name, value: command.value });
    case "SetAttributeNS": return Object.freeze({ tag: "SetAttributeNS", resource: command.resource, namespace: command.namespace, name: command.name, value: command.value });
    case "SetProperty": return Object.freeze({ tag: "SetProperty", resource: command.resource, name: command.name, value: command.value });
    case "SetClassName": return Object.freeze({ tag: "SetClassName", resource: command.resource, value: command.value });
    case "ToggleClass": return Object.freeze({ tag: "ToggleClass", resource: command.resource, name: command.name, enabled: command.enabled });
    case "SetStyle": return Object.freeze({ tag: "SetStyle", resource: command.resource, cssText: command.cssText });
    case "SetStyleProperty": return Object.freeze({ tag: "SetStyleProperty", resource: command.resource, name: command.name, value: command.value });
    case "RemoveStyle": return Object.freeze({ tag: "RemoveStyle", resource: command.resource, name: command.name });
    case "InsertNode": return Object.freeze({ tag: "InsertNode", resource: command.resource, node: command.node, marker: command.marker });
    case "RemoveNode": return Object.freeze({ tag: "RemoveNode", resource: command.resource });
    case "Listen": return Object.freeze(command.capture === undefined
      ? { tag: "Listen", resource: command.resource, name: command.name, handler: command.handler, delegated: command.delegated }
      : { tag: "Listen", resource: command.resource, name: command.name, handler: command.handler, delegated: command.delegated, capture: command.capture });
    case "Unlisten": return Object.freeze(command.capture === undefined
      ? { tag: "Unlisten", resource: command.resource, name: command.name, handler: command.handler, delegated: command.delegated }
      : { tag: "Unlisten", resource: command.resource, name: command.name, handler: command.handler, delegated: command.delegated, capture: command.capture });
  }
};

class ExternallyRemovedError extends Error {
  constructor(readonly resource: DomResourceId) { super(`DOM node is externally removed: ${resource}`); }
}

interface DelegatedRegistration {
  readonly element: DelegatedEventElement;
  readonly handler: EventListener;
  readonly release: Cleanup;
}

export function createBrowser(resources: ReadonlyMap<DomResourceId, Node>, handlers: ReadonlyMap<string, EventListener>): Browser {
  const listeners = new Map<DomResourceId, Array<readonly [EventTarget, string, EventListener, boolean]>>();
  const delegatedRegistrations = new Map<DomResourceId, Map<string, DelegatedRegistration>>();
  const resolve = (resource: DomResourceId): Node => {
    const node = resources.get(resource);
    if (!node) throw new Error(`DOM resource is unavailable: ${resource}`);
    return node;
  };
  const applyOne = (command: DomCommand): void => {
    switch (command.tag) {
      case "SetText": resolve(command.resource).textContent = command.value; return;
      case "AppendText": { const node = resolve(command.resource); node.appendChild((node.ownerDocument ?? document).createTextNode(command.value)); return; }
      case "SetAttribute": { const element = resolve(command.resource) as Element; command.value === null ? element.removeAttribute(command.name) : element.setAttribute(command.name, command.value); return; }
      case "SetAttributeNS": { const element = resolve(command.resource) as Element; command.value === null ? element.removeAttributeNS(command.namespace, command.name) : element.setAttributeNS(command.namespace, command.name, command.value); return; }
      case "SetProperty": (resolve(command.resource) as unknown as Record<string, unknown>)[command.name] = command.value; return;
      case "SetClassName": { const element = resolve(command.resource) as Element; command.value === null ? element.removeAttribute("class") : element.className = command.value; return; }
      case "ToggleClass": (resolve(command.resource) as Element).classList.toggle(command.name, command.enabled); return;
      case "SetStyle": (resolve(command.resource) as HTMLElement | SVGElement).style.cssText = command.cssText; return;
      case "SetStyleProperty": (resolve(command.resource) as HTMLElement | SVGElement).style.setProperty(command.name, command.value); return;
      case "RemoveStyle": (resolve(command.resource) as HTMLElement | SVGElement).style.removeProperty(command.name); return;
      case "InsertNode": {
        const parent = resolve(command.resource);
        const child = resolve(command.node);
        const marker = command.marker === null ? null : resolve(command.marker);
        if (marker && marker.parentNode !== parent) throw new ExternallyRemovedError(command.marker ?? command.resource);
        parent.insertBefore(child, marker);
        return;
      }
      case "RemoveNode": {
        const node = resolve(command.resource);
        if (!node.parentNode) throw new ExternallyRemovedError(command.resource);
        node.parentNode.removeChild(node);
        return;
      }
      case "Listen": {
        const node = resolve(command.resource);
        const handler = handlers.get(command.handler);
        if (!handler) throw new Error(`DOM handler is unavailable: ${command.handler}`);
        if (command.delegated) {
          const element = node as DelegatedEventElement;
          let byEvent = delegatedRegistrations.get(command.resource);
          if (!byEvent) {
            byEvent = new Map();
            delegatedRegistrations.set(command.resource, byEvent);
          }
          const existing = byEvent.get(command.name);
          if (existing) {
            existing.release();
            byEvent.delete(command.name);
          }
          element[`$$${command.name}`] = handler;
          const release = acquireDelegatedEventListener(node.ownerDocument ?? document, command.name);
          byEvent.set(command.name, { element, handler, release });
        } else {
          const capture = command.capture ?? false;
          node.addEventListener(command.name, handler, capture);
          listeners.set(command.resource, [...(listeners.get(command.resource) ?? []), [node, command.name, handler, capture]]);
        }
        return;
      }
      case "Unlisten": {
        const node = resolve(command.resource);
        const handler = handlers.get(command.handler);
        if (command.delegated) {
          const element = node as DelegatedEventElement;
          const byEvent = delegatedRegistrations.get(command.resource);
          const registration = byEvent?.get(command.name);
          if (registration && handler && registration.handler === handler) {
            if (element[`$$${command.name}`] === registration.handler) {
              delete element[`$$${command.name}`];
              delete element[`$$${command.name}Data`];
            }
            registration.release();
            byEvent?.delete(command.name);
            if (byEvent && byEvent.size === 0) delegatedRegistrations.delete(command.resource);
          } else if (handler && element[`$$${command.name}`] === handler) {
            delete element[`$$${command.name}`];
            delete element[`$$${command.name}Data`];
          }
        } else if (handler) {
          const capture = command.capture ?? false;
          node.removeEventListener(command.name, handler, capture);
          const existing = listeners.get(command.resource);
          if (existing) {
            const idx = existing.findIndex(([target, name, fn, cap]) => target === node && name === command.name && fn === handler && cap === capture);
            if (idx !== -1) existing.splice(idx, 1);
            if (existing.length === 0) listeners.delete(command.resource);
          }
        }
        return;
      }
    }
  };
  return {
    apply(command) {
      const result = this.applySequence([command]);
      return result.failure ? { tag: "Failed" as const, failure: result.failure } : applied(undefined);
    },
    applySequence(commands) {
      const appliedRecords: DomSequenceRecord[] = [];
      for (let index = 0; index < commands.length; index++) {
        try {
          applyOne(commands[index]);
          appliedRecords.push({ index, command: commands[index] });
        } catch (error) {
          const failedCommand = commands[index];
          const failure: DomFailure = error instanceof ExternallyRemovedError
            ? { tag: "DomNodeExternallyRemoved", resource: error.resource, detail: error.message, failedCommand, cause: error }
            : { tag: "DomFailure", message: error instanceof Error ? error.message : String(error), failedCommand, cause: error };
          return { applied: appliedRecords, unapplied: commands.slice(index + 1), failure };
        }
      }
      return { applied: appliedRecords, unapplied: [] };
    },
    cleanup(resource) {
      for (const [target, name, listener, capture] of listeners.get(resource) ?? []) target.removeEventListener(name, listener, capture);
      listeners.delete(resource);
      const byEvent = delegatedRegistrations.get(resource);
      if (byEvent) {
        for (const [name, registration] of byEvent) {
          if (registration.element[`$$${name}`] === registration.handler) {
            delete registration.element[`$$${name}`];
            delete registration.element[`$$${name}Data`];
          }
          registration.release();
        }
        delegatedRegistrations.delete(resource);
      }
    },
  };
}

export interface DomProjection {
  readonly browser: Browser;
  readonly document: Document;
  readonly owner: Owner | undefined;
  readonly nodes: Map<DomResourceId, Node>;
  readonly nodeIds: WeakMap<Node, DomResourceId>;
  readonly handlers: Map<string, EventListener>;
  readonly handlerIds: WeakMap<EventListener, string>;
}
const DomProjectionContext: Context<DomProjection | undefined> = createContext<DomProjection | undefined>(undefined);
export class DomProjectionError extends Error {
  readonly failure: DomFailure;
  constructor(failure: DomFailure) {
    const message = failure.tag === "DomProjectionUnavailable"
      ? `DOM projection is unavailable: ${failure.operation}`
      : failure.tag === "DomFailure"
        ? `DomFailure: ${failure.message}`
        : `${failure.tag}: ${failure.detail}`;
    super(message, failure.cause !== undefined ? { cause: failure.cause } : undefined);
    this.name = "DomProjectionError";
    this.failure = failure;
  }
}
interface RetainedNodeEntry {
  readonly node: Node;
  count: number;
  ownedCount: number;
}
interface RetainedHandlerEntry {
  readonly handler: EventListener;
  count: number;
  ownedCount: number;
}
interface ProjectionRetentionState {
  readonly nodeRefs: Map<DomResourceId, RetainedNodeEntry>;
  readonly handlerRefs: Map<string, RetainedHandlerEntry>;
}
interface RetainedResource {
  readonly id: DomResourceId;
  readonly release: Cleanup;
}
interface RetainedHandler {
  readonly id: string;
  readonly release: Cleanup;
}
type DelegatedDataUpdate =
  | { readonly hasData: true; readonly value: unknown }
  | { readonly hasData: false };
const noopCleanup: Cleanup = () => undefined;
const isInactiveOwner = (owner: Owner | undefined): boolean => {
  for (let current = owner; current !== undefined; current = current.parent) {
    if (current.state !== "alive") return true;
  }
  return false;
};
const resolveEventListener = (value: unknown): EventListener => {
  if (typeof value === "function") return value as EventListener;
  if (typeof value === "object" && value !== null && typeof (value as { readonly handleEvent?: unknown }).handleEvent === "function") {
    return value as EventListener;
  }
  throw new TypeError("Event listener must be a function or EventListenerObject");
};
const applyDelegatedData = (node: Element, name: string, update: DelegatedDataUpdate): void => {
  const element = node as DelegatedEventElement;
  if (update.hasData) element[`$$${name}Data`] = update.value;
  else delete element[`$$${name}Data`];
};
const projectionRetentions = new WeakMap<DomProjection, ProjectionRetentionState>();
const retentionOf = (projection: DomProjection): ProjectionRetentionState => {
  let state = projectionRetentions.get(projection);
  if (!state) {
    state = { nodeRefs: new Map(), handlerRefs: new Map() };
    projectionRetentions.set(projection, state);
  }
  return state;
};
const releaseAllManaged = (projection: DomProjection): void => {
  const state = projectionRetentions.get(projection);
  if (!state) return;
  let firstError: unknown;
  let hasError = false;
  for (const [id, entry] of [...state.nodeRefs]) {
    if (entry.ownedCount > 0) continue;
    try {
      projection.browser.cleanup(id);
    } catch (error) {
      if (!hasError) {
        hasError = true;
        firstError = error;
      }
    } finally {
      state.nodeRefs.delete(id);
      if (projection.nodes.get(id) === entry.node) projection.nodes.delete(id);
      if (projection.nodeIds.get(entry.node) === id) projection.nodeIds.delete(entry.node);
    }
  }
  for (const [id, entry] of [...state.handlerRefs]) {
    if (entry.ownedCount > 0) continue;
    state.handlerRefs.delete(id);
    if (projection.handlers.get(id) === entry.handler) projection.handlers.delete(id);
    if (projection.handlerIds.get(entry.handler) === id) projection.handlerIds.delete(entry.handler);
  }
  if (hasError) throw firstError;
};

export function mountDomProjection(input: { readonly document: Document; readonly browser?: Browser }): DomProjection {
  const nodes = new Map<DomResourceId, Node>();
  const handlers = new Map<string, EventListener>();
  const owner = getOwner();
  const projection: DomProjection = {
    browser: input.browser ?? createBrowser(nodes, handlers),
    document: input.document,
    owner,
    nodes,
    nodeIds: new WeakMap(),
    handlers,
    handlerIds: new WeakMap(),
  };
  provideContext(DomProjectionContext, projection);
  if (owner && owner.state === "alive") {
    onCleanup(() => { releaseAllManaged(projection); });
  }
  return projection;
}
export const resolveProjection = (operation: string): DomProjection => {
  const projection = useContext(DomProjectionContext);
  if (!projection) throw new DomProjectionError({ tag: "DomProjectionUnavailable", operation });
  return projection;
};
const ambientProjection = (): DomProjection | undefined => useContext(DomProjectionContext);
let domResourceCounter = 0;
const nextManagedNodeId = (projection: DomProjection, state: ProjectionRetentionState): DomResourceId => {
  let id = `n${++domResourceCounter}`;
  while (projection.nodes.has(id) || state.nodeRefs.has(id)) id = `n${++domResourceCounter}`;
  return id;
};
const nextManagedHandlerId = (projection: DomProjection, state: ProjectionRetentionState): string => {
  let id = `h${++domResourceCounter}`;
  while (projection.handlers.has(id) || state.handlerRefs.has(id)) id = `h${++domResourceCounter}`;
  return id;
};
const retainNode = (projection: DomProjection, node: Node, owned = false): RetainedResource => {
  const state = retentionOf(projection);
  const existingId = projection.nodeIds.get(node);
  let id: DomResourceId;
  let entry: RetainedNodeEntry;
  if (existingId !== undefined && projection.nodes.get(existingId) === node) {
    const managed = state.nodeRefs.get(existingId);
    if (!managed) return { id: existingId, release: noopCleanup };
    if (managed.node === node) {
      managed.count += 1;
      if (owned) managed.ownedCount += 1;
      id = existingId;
      entry = managed;
    } else {
      id = nextManagedNodeId(projection, state);
      entry = { node, count: 1, ownedCount: owned ? 1 : 0 };
      state.nodeRefs.set(id, entry);
      projection.nodeIds.set(node, id);
      projection.nodes.set(id, node);
    }
  } else {
    id = nextManagedNodeId(projection, state);
    entry = { node, count: 1, ownedCount: owned ? 1 : 0 };
    state.nodeRefs.set(id, entry);
    projection.nodeIds.set(node, id);
    projection.nodes.set(id, node);
  }
  let released = false;
  return {
    id,
    release: () => {
      if (released) return;
      released = true;
      if (state.nodeRefs.get(id) !== entry) return;
      entry.count -= 1;
      if (owned) entry.ownedCount -= 1;
      if (entry.count <= 0) {
        state.nodeRefs.delete(id);
        if (projection.nodes.get(id) === node) projection.nodes.delete(id);
        if (projection.nodeIds.get(node) === id) projection.nodeIds.delete(node);
      }
    },
  };
};
const retainHandler = (projection: DomProjection, handler: EventListener, owned = false): RetainedHandler => {
  const state = retentionOf(projection);
  const existingId = projection.handlerIds.get(handler);
  let id: string;
  let entry: RetainedHandlerEntry;
  if (existingId !== undefined && projection.handlers.get(existingId) === handler) {
    const managed = state.handlerRefs.get(existingId);
    if (!managed) return { id: existingId, release: noopCleanup };
    if (managed.handler === handler) {
      managed.count += 1;
      if (owned) managed.ownedCount += 1;
      id = existingId;
      entry = managed;
    } else {
      id = nextManagedHandlerId(projection, state);
      entry = { handler, count: 1, ownedCount: owned ? 1 : 0 };
      state.handlerRefs.set(id, entry);
      projection.handlerIds.set(handler, id);
      projection.handlers.set(id, handler);
    }
  } else {
    id = nextManagedHandlerId(projection, state);
    entry = { handler, count: 1, ownedCount: owned ? 1 : 0 };
    state.handlerRefs.set(id, entry);
    projection.handlerIds.set(handler, id);
    projection.handlers.set(id, handler);
  }
  let released = false;
  return {
    id,
    release: () => {
      if (released) return;
      released = true;
      if (state.handlerRefs.get(id) !== entry) return;
      entry.count -= 1;
      if (owned) entry.ownedCount -= 1;
      if (entry.count <= 0) {
        state.handlerRefs.delete(id);
        if (projection.handlers.get(id) === handler) projection.handlers.delete(id);
        if (projection.handlerIds.get(handler) === id) projection.handlerIds.delete(handler);
      }
    },
  };
};
const withNodeResource = <T>(projection: DomProjection, node: Node, run: (resource: DomResourceId) => T): T => {
  const retained = retainNode(projection, node, false);
  try {
    return run(retained.id);
  } finally {
    retained.release();
  }
};
const applyCommands = (projection: DomProjection, commands: readonly DomCommand[]): DomSequenceResult => {
  const result = projection.browser.applySequence(commands);
  if (result.failure) throw new DomProjectionError(result.failure);
  return result;
};
const applyCleanupCommand = (projection: DomProjection, command: DomCommand): void => {
  const result = projection.browser.applySequence([command]);
  if (!result.failure) return;
  switch (result.failure.tag) {
    case "DomNodeExternallyRemoved":
      return;
    case "DomFailure":
    case "DomProjectionUnavailable":
      throw new DomProjectionError(result.failure);
    default: {
      const exhaustive: never = result.failure;
      throw new DomProjectionError(exhaustive);
    }
  }
};

export function template(html: string, isImportNode = false, isSVG = false, isMathML = false): () => Element {
  let cached: Element | undefined;
  const make = (): Element => {
    const doc = resolveProjection("template").document;
    if (isMathML) {
      const source = doc.createElementNS("http://www.w3.org/1998/Math/MathML", "template");
      source.innerHTML = html;
      const node = source.firstElementChild;
      if (!node) throw new Error("template has no element");
      return node;
    }
    const source = doc.createElement("template");
    source.innerHTML = html;
    const node = isSVG ? source.content.firstElementChild?.firstElementChild : source.content.firstElementChild;
    if (!node) throw new Error("template has no element");
    return node;
  };
  return isImportNode
    ? () => resolveProjection("template").document.importNode(cached ?? (cached = make()), true) as Element
    : () => (cached ?? (cached = make())).cloneNode(true) as Element;
}
const flattenNodes = (value: unknown): Node[] => {
  if (Array.isArray(value)) return value.filter((item): item is Node => item instanceof Node);
  return value instanceof Node ? [value] : [];
};
const materializeNodes = (doc: Document, value: unknown): Node[] => {
  const values = value == null || typeof value === "boolean" ? [] : (Array.isArray(value) ? value : [value]);
  return values.map(item => item instanceof Node ? item : doc.createTextNode(String(item)));
};
const placeNodes = (
  projection: DomProjection,
  parentId: DomResourceId,
  next: readonly Node[],
  previous: unknown,
  retainedPlaced: ReadonlyMap<Node, RetainedResource>,
  markerId: DomResourceId | null,
): { readonly placed: unknown; readonly retained: Map<Node, RetainedResource>; readonly failure?: DomFailure } => {
  const prevEntries: Array<{ readonly node: Node; readonly id: DomResourceId; readonly existing?: RetainedResource }> = [];
  const seenPrev = new Set<Node>();
  const tempPrevReleases: Cleanup[] = [];
  const nextEntries: Array<{ readonly node: Node; readonly retained: RetainedResource }> = [];
  const keptNext = new Set<RetainedResource>();
  const releasePrev: RetainedResource[] = [];
  try {
    const commands: DomCommand[] = [];
    for (const node of flattenNodes(previous)) {
      if (seenPrev.has(node)) continue;
      seenPrev.add(node);
      const existing = retainedPlaced.get(node);
      if (existing) {
        prevEntries.push({ node, id: existing.id, existing });
        commands.push({ tag: "RemoveNode", resource: existing.id });
      } else {
        const temp = retainNode(projection, node, false);
        tempPrevReleases.push(temp.release);
        prevEntries.push({ node, id: temp.id });
        commands.push({ tag: "RemoveNode", resource: temp.id });
      }
    }
    for (const node of next) {
      const retained = retainNode(projection, node, true);
      nextEntries.push({ node, retained });
      commands.push({ tag: "InsertNode", resource: parentId, node: retained.id, marker: markerId });
    }
    const result = projection.browser.applySequence(commands);
    const removedIds = new Set<DomResourceId>();
    const insertedIds = new Set<DomResourceId>();
    for (const record of result.applied) {
      if (record.command.tag === "RemoveNode") removedIds.add(record.command.resource);
      else if (record.command.tag === "InsertNode") insertedIds.add(record.command.node);
    }
    const live: Node[] = [];
    const nextRetained = new Map<Node, RetainedResource>();
    for (const entry of prevEntries) {
      if (removedIds.has(entry.id)) {
        if (entry.existing) releasePrev.push(entry.existing);
      } else if (!nextRetained.has(entry.node)) {
        live.push(entry.node);
        if (entry.existing) nextRetained.set(entry.node, entry.existing);
      }
    }
    for (const [node, existing] of retainedPlaced) {
      if (!seenPrev.has(node)) releasePrev.push(existing);
    }
    for (const entry of nextEntries) {
      if (insertedIds.has(entry.retained.id) && !nextRetained.has(entry.node)) {
        live.push(entry.node);
        nextRetained.set(entry.node, entry.retained);
        keptNext.add(entry.retained);
      }
    }
    const placed = live.length === 0 ? undefined : live.length === 1 ? live[0] : live;
    return { placed, retained: nextRetained, failure: result.failure };
  } finally {
    for (const entry of nextEntries) {
      if (!keptNext.has(entry.retained)) entry.retained.release();
    }
    for (const release of tempPrevReleases) release();
    for (const retained of releasePrev) retained.release();
  }
};
export function insert(parent: Node, accessor: unknown, marker?: Node | null, initial?: unknown): unknown {
  const owner = getOwner();
  if (isInactiveOwner(owner)) return undefined;
  const projection = resolveProjection("insert");
  const owned = owner !== undefined && owner.state === "alive";
  const retainedParent = retainNode(projection, parent, owned);
  let retainedMarker: RetainedResource | undefined;
  try {
    retainedMarker = marker ? retainNode(projection, marker, owned) : undefined;
  } catch (error) {
    retainedParent.release();
    throw error;
  }
  let retainedPlaced = new Map<Node, RetainedResource>();
  let previous = initial;
  let disposed = false;
  const isDisposed = (): boolean => disposed || isInactiveOwner(owner);
  const removeAndRelease = (targetPrevious: unknown, targetRetained: Map<Node, RetainedResource>): void => {
    let firstError: unknown;
    let hasError = false;
    try {
      const unique = new Set(flattenNodes(targetPrevious));
      for (const node of unique) {
        const existing = targetRetained.get(node);
        try {
          if (existing && projection.nodes.get(existing.id) === node) {
            applyCleanupCommand(projection, { tag: "RemoveNode", resource: existing.id });
          } else {
            withNodeResource(projection, node, id => {
              applyCleanupCommand(projection, { tag: "RemoveNode", resource: id });
            });
          }
        } catch (error) {
          if (!hasError) {
            hasError = true;
            firstError = error;
          }
        }
      }
    } finally {
      for (const retained of targetRetained.values()) retained.release();
      targetRetained.clear();
    }
    if (hasError) throw firstError;
  };
  onCleanup(() => {
    disposed = true;
    try {
      removeAndRelease(previous, retainedPlaced);
    } finally {
      previous = undefined;
      retainedMarker?.release();
      retainedParent.release();
    }
  });
  const place = (value: unknown): unknown => {
    if (isDisposed()) return undefined;
    const next = materializeNodes(projection.document, value);
    if (isDisposed()) return undefined;
    const outcome = placeNodes(projection, retainedParent.id, next, previous, retainedPlaced, retainedMarker?.id ?? null);
    if (isDisposed()) {
      try {
        removeAndRelease(outcome.placed, outcome.retained);
      } finally {
        previous = undefined;
        retainedPlaced.clear();
      }
      return undefined;
    }
    retainedPlaced = outcome.retained;
    previous = outcome.placed;
    if (outcome.failure) throw new DomProjectionError(outcome.failure);
    return outcome.placed;
  };
  if (typeof accessor === "function") {
    createEffect(() => {
      if (isDisposed()) return;
      const value = (accessor as () => unknown)();
      if (isDisposed()) return;
      place(value);
    });
  } else {
    try {
      place(accessor);
    } catch (error) {
      if (retainedPlaced.size === 0 && !isDisposed()) {
        retainedMarker?.release();
        retainedParent.release();
      }
      throw error;
    }
  }
  return previous;
}
export function effect<T>(run: (previous?: T) => T, initial?: T): void { let previous = initial; createEffect(() => { previous = run(previous); }); }
export function setAttribute(node: Element, name: string, value: unknown): void {
  const projection = resolveProjection("setAttribute");
  withNodeResource(projection, node, resource => {
    applyCommands(projection, [{ tag: "SetAttribute", resource, name, value: value == null ? null : String(value) }]);
  });
}
export function setAttributeNS(node: Element, namespace: string, name: string, value: unknown): void {
  const projection = resolveProjection("setAttributeNS");
  withNodeResource(projection, node, resource => {
    applyCommands(projection, [{ tag: "SetAttributeNS", resource, namespace, name, value: value == null ? null : String(value) }]);
  });
}
export function setBoolAttribute(node: Element, name: string, value: unknown): void {
  const projection = resolveProjection("setBoolAttribute");
  withNodeResource(projection, node, resource => {
    applyCommands(projection, [{ tag: "SetAttribute", resource, name, value: value ? "" : null }]);
  });
}
export function className(node: Element, value: unknown): void {
  const projection = resolveProjection("className");
  withNodeResource(projection, node, resource => {
    applyCommands(projection, [{ tag: "SetClassName", resource, value: value == null ? null : String(value) }]);
  });
}
const buildClassListCommands = (resource: DomResourceId, value: Record<string, unknown>, previous: Record<string, unknown>): DomCommand[] => {
  const commands: DomCommand[] = [];
  for (const name of Object.keys(previous)) if (!value[name]) commands.push({ tag: "ToggleClass", resource, name, enabled: false });
  for (const [name, enabled] of Object.entries(value)) if (Boolean(enabled) !== Boolean(previous[name])) commands.push({ tag: "ToggleClass", resource, name, enabled: Boolean(enabled) });
  return commands;
};
export function classList(node: Element, value: Record<string, unknown>, previous: Record<string, unknown> = {}): Record<string, unknown> {
  const projection = resolveProjection("classList");
  return withNodeResource(projection, node, resource => {
    applyCommands(projection, buildClassListCommands(resource, value, previous));
    return { ...value };
  });
}
const buildStyleCommands = (resource: DomResourceId, value: string | Record<string, string | null> | null, previous?: string | Record<string, string | null>): DomCommand[] => {
  const commands: DomCommand[] = [];
  if (typeof value === "string") commands.push({ tag: "SetStyle", resource, cssText: value });
  else {
    if (typeof previous === "string") commands.push({ tag: "SetStyle", resource, cssText: "" });
    const prev = typeof previous === "object" && previous ? previous : {};
    for (const name of Object.keys(prev)) if (!value || !(name in value)) commands.push({ tag: "RemoveStyle", resource, name });
    if (value) for (const [name, entry] of Object.entries(value)) commands.push(entry == null ? { tag: "RemoveStyle", resource, name } : { tag: "SetStyleProperty", resource, name, value: entry });
  }
  return commands;
};
export function setStyleProperty(node: HTMLElement | SVGElement, name: string, value: unknown): void {
  const projection = resolveProjection("setStyleProperty");
  withNodeResource(projection, node, resource => {
    applyCommands(projection, [value == null ? { tag: "RemoveStyle", resource, name } : { tag: "SetStyleProperty", resource, name, value: String(value) }]);
  });
}
export function style(node: HTMLElement | SVGElement, value: string | Record<string, string | null> | null, previous?: string | Record<string, string | null>): string | Record<string, string | null> | null {
  const projection = resolveProjection("style");
  return withNodeResource(projection, node, resource => {
    applyCommands(projection, buildStyleCommands(resource, value, previous));
    return value;
  });
}
export function addEventListener(node: Element, name: string, handler: EventListenerOrEventListenerObject | readonly [EventListener, unknown], delegate = false): void {
  const owner = getOwner();
  if (isInactiveOwner(owner)) return;
  const projection = resolveProjection("addEventListener");
  let listener: EventListener;
  let delegatedData: DelegatedDataUpdate | undefined;
  if (delegate) {
    if (Array.isArray(handler)) {
      const [fn, data] = handler;
      if (typeof fn !== "function") throw new TypeError("Delegated event listener must be a function");
      listener = fn as EventListener;
      delegatedData = handler.length > 1 && data !== undefined ? { hasData: true, value: data } : { hasData: false };
    } else {
      if (typeof handler !== "function") throw new TypeError("Delegated event listener must be a function");
      listener = handler as EventListener;
      delegatedData = { hasData: false };
    }
  } else if (Array.isArray(handler)) {
    const [fn, data] = handler;
    if (typeof fn !== "function") throw new TypeError("Event listener must be a function");
    listener = event => (fn as (...args: unknown[]) => void).call(node, data, event);
  } else {
    listener = resolveEventListener(handler);
  }
  const owned = owner !== undefined && owner.state === "alive";
  const retainedNode = retainNode(projection, node, owned);
  let retainedHandler: RetainedHandler | undefined;
  try {
    retainedHandler = retainHandler(projection, listener, owned);
    applyCommands(projection, [{ tag: "Listen", resource: retainedNode.id, name, handler: retainedHandler.id, delegated: delegate }]);
  } catch (error) {
    retainedHandler?.release();
    retainedNode.release();
    throw error;
  }
  if (isInactiveOwner(owner)) {
    try {
      applyCleanupCommand(projection, { tag: "Unlisten", resource: retainedNode.id, name, handler: retainedHandler.id, delegated: delegate });
    } finally {
      retainedHandler.release();
      retainedNode.release();
    }
    return;
  }
  if (delegatedData) applyDelegatedData(node, name, delegatedData);
  const activeHandler = retainedHandler;
  onCleanup(() => {
    try {
      applyCleanupCommand(projection, { tag: "Unlisten", resource: retainedNode.id, name, handler: activeHandler.id, delegated: delegate });
    } finally {
      activeHandler.release();
      retainedNode.release();
    }
  });
}
export function delegateEvents(names: string[], target?: Document): void {
  const owner = getOwner();
  if (isInactiveOwner(owner)) return;
  const doc = target ?? ambientProjection()?.document ?? (globalThis as { document?: Document }).document;
  if (!doc) throw new DomProjectionError({ tag: "DomProjectionUnavailable", operation: "delegateEvents" });
  for (const name of names) {
    if (isInactiveOwner(owner)) break;
    const release = acquireDelegatedEventListener(doc, name);
    if (isInactiveOwner(owner)) {
      release();
      break;
    }
    if (owner) onCleanup(release);
  }
}
const svgNamespaces: Record<string, string> = { xlink: "http://www.w3.org/1999/xlink", xml: "http://www.w3.org/XML/1998/namespace" };
const delegatedEventNames = new Set(["beforeinput", "click", "dblclick", "contextmenu", "focusin", "focusout", "input", "keydown", "keyup", "mousedown", "mousemove", "mouseout", "mouseover", "mouseup", "pointerdown", "pointermove", "pointerout", "pointerover", "pointerup", "touchend", "touchmove", "touchstart"]);
const attributeAliases: Record<string, string> = { className: "class", htmlFor: "for" };
interface ActiveSpreadListener {
  readonly name: string;
  readonly handler: string;
  readonly delegated: boolean;
  readonly capture?: boolean;
  readonly releaseHandler: Cleanup;
}
interface PendingSpreadUnlisten {
  readonly prop: string;
  readonly entry: ActiveSpreadListener;
}
interface PendingSpreadListen {
  readonly prop: string;
  readonly entry: ActiveSpreadListener;
  readonly commandIndex: number;
  readonly delegatedData?: DelegatedDataUpdate;
}
interface PendingPropUpdate {
  readonly prop: string;
  readonly isRemoval: boolean;
  readonly storedValue: unknown;
  readonly unlistenStart: number;
  readonly unlistenEnd: number;
  readonly commandStart: number;
  readonly commandEnd: number;
}
const unlistenCommandOf = (resource: DomResourceId, entry: ActiveSpreadListener): DomCommand =>
  entry.capture === undefined
    ? { tag: "Unlisten", resource, name: entry.name, handler: entry.handler, delegated: entry.delegated }
    : { tag: "Unlisten", resource, name: entry.name, handler: entry.handler, delegated: entry.delegated, capture: entry.capture };
const listenCommandOf = (resource: DomResourceId, entry: ActiveSpreadListener): DomCommand =>
  entry.capture === undefined
    ? { tag: "Listen", resource, name: entry.name, handler: entry.handler, delegated: entry.delegated }
    : { tag: "Listen", resource, name: entry.name, handler: entry.handler, delegated: entry.delegated, capture: entry.capture };
const emitAssignProp = (
  projection: DomProjection,
  node: Element,
  resource: DomResourceId,
  prop: string,
  value: unknown,
  prev: unknown,
  isSVG: boolean,
  owned: boolean,
  commands: DomCommand[],
  unlisten: DomCommand[],
  activeListeners: ReadonlyMap<string, ActiveSpreadListener>,
  unlistenRecords: PendingSpreadUnlisten[],
  pendingNewListeners: PendingSpreadListen[],
): unknown => {
  if (prop === "style") {
    commands.push(...buildStyleCommands(resource, value as string | Record<string, string | null> | null, prev as string | Record<string, string | null> | undefined));
    return value;
  }
  if (prop === "classList") {
    const nextClassList = (value ?? {}) as Record<string, unknown>;
    commands.push(...buildClassListCommands(resource, nextClassList, (prev ?? {}) as Record<string, unknown>));
    return { ...nextClassList };
  }
  if (value === prev) return value;
  if (prop === "ref") { if (typeof value === "function") (value as (element: Element) => void)(node); return value; }
  const scheduleUnlisten = (): void => {
    const existing = activeListeners.get(prop);
    if (!existing) return;
    unlisten.push(unlistenCommandOf(resource, existing));
    unlistenRecords.push({ prop, entry: existing });
  };
  const scheduleListen = (name: string, fn: EventListener, delegated: boolean, capture?: boolean, delegatedData?: DelegatedDataUpdate): void => {
    const retained = retainHandler(projection, fn, owned);
    const entry: ActiveSpreadListener = capture === undefined
      ? { name, handler: retained.id, delegated, releaseHandler: retained.release }
      : { name, handler: retained.id, delegated, capture, releaseHandler: retained.release };
    const commandIndex = commands.length;
    commands.push(listenCommandOf(resource, entry));
    pendingNewListeners.push(delegatedData === undefined ? { prop, entry, commandIndex } : { prop, entry, commandIndex, delegatedData });
  };
  if (prop.startsWith("on:")) {
    const name = prop.slice(3);
    scheduleUnlisten();
    if (value) scheduleListen(name, resolveEventListener(value), false);
    return value;
  }
  if (prop.startsWith("oncapture:")) {
    const name = prop.slice(10);
    scheduleUnlisten();
    if (value) scheduleListen(name, resolveEventListener(value), false, true);
    return value;
  }
  if (prop.startsWith("on")) {
    const name = prop.slice(2).toLowerCase();
    const delegated = delegatedEventNames.has(name);
    scheduleUnlisten();
    if (value != null) {
      if (Array.isArray(value)) {
        const [fn, data] = value;
        if (typeof fn === "function") {
          if (delegated) {
            const delegatedData: DelegatedDataUpdate = value.length > 1 && data !== undefined ? { hasData: true, value: data } : { hasData: false };
            scheduleListen(name, fn as EventListener, true, undefined, delegatedData);
          } else {
            const wrapped: EventListener = event => (fn as (...args: unknown[]) => void).call(node, data, event);
            scheduleListen(name, wrapped, false);
          }
        }
      } else if (typeof value === "function") {
        if (delegated) scheduleListen(name, value as EventListener, true, undefined, { hasData: false });
        else scheduleListen(name, value as EventListener, false);
      } else if (!delegated && typeof value === "object" && typeof (value as { readonly handleEvent?: unknown }).handleEvent === "function") {
        scheduleListen(name, value as EventListener, false);
      }
    }
    return value;
  }
  if (prop.startsWith("style:")) {
    const name = prop.slice(6);
    commands.push(value == null ? { tag: "RemoveStyle", resource, name } : { tag: "SetStyleProperty", resource, name, value: String(value) });
    return value;
  }
  if (prop.startsWith("class:")) {
    commands.push({ tag: "ToggleClass", resource, name: prop.slice(6), enabled: Boolean(value) });
    return value;
  }
  if (prop.startsWith("attr:")) { commands.push({ tag: "SetAttribute", resource, name: prop.slice(5), value: value == null ? null : String(value) }); return value; }
  if (prop.startsWith("bool:")) { commands.push({ tag: "SetAttribute", resource, name: prop.slice(5), value: value ? "" : null }); return value; }
  if (prop.startsWith("prop:")) { commands.push({ tag: "SetProperty", resource, name: prop.slice(5), value }); return value; }
  if (!isSVG && (prop === "class" || prop === "className")) { commands.push({ tag: "SetClassName", resource, value: value == null ? null : String(value) }); return value; }
  if (isSVG && prop.includes(":")) {
    const [prefix, local] = prop.split(":", 2);
    const ns = svgNamespaces[prefix];
    if (ns) { commands.push({ tag: "SetAttributeNS", resource, namespace: ns, name: local, value: value == null ? null : String(value) }); return value; }
  }
  if (!isSVG && prop in node) { commands.push({ tag: "SetProperty", resource, name: prop, value }); return value; }
  commands.push({ tag: "SetAttribute", resource, name: attributeAliases[prop] ?? prop, value: value == null ? null : String(value) });
  return value;
};
const unlistenIndividually = (projection: DomProjection, resource: DomResourceId, entries: readonly ActiveSpreadListener[]): void => {
  let firstError: unknown;
  let hasError = false;
  for (const entry of entries) {
    try {
      applyCleanupCommand(projection, unlistenCommandOf(resource, entry));
    } catch (error) {
      if (!hasError) {
        hasError = true;
        firstError = error;
      }
    }
  }
  if (hasError) throw firstError;
};
const applyPartialClassList = (
  previous: unknown,
  applied: readonly DomSequenceRecord[],
  from: number,
  to: number,
): Record<string, unknown> => {
  const next: Record<string, unknown> = typeof previous === "object" && previous !== null
    ? { ...(previous as Record<string, unknown>) }
    : {};
  for (let i = from; i < to; i += 1) {
    const cmd = applied[i].command;
    if (cmd.tag === "ToggleClass") {
      if (cmd.enabled) next[cmd.name] = true;
      else delete next[cmd.name];
    }
  }
  return next;
};
const applyPartialStyle = (
  previous: unknown,
  applied: readonly DomSequenceRecord[],
  from: number,
  to: number,
): string | Record<string, string | null> => {
  let next: string | Record<string, string | null> = typeof previous === "string"
    ? previous
    : typeof previous === "object" && previous !== null
      ? { ...(previous as Record<string, string | null>) }
      : {};
  for (let i = from; i < to; i += 1) {
    const cmd = applied[i].command;
    if (cmd.tag === "SetStyle") {
      next = cmd.cssText === "" ? {} : cmd.cssText;
    } else if (cmd.tag === "SetStyleProperty") {
      if (typeof next === "string") next = {};
      next[cmd.name] = cmd.value;
    } else if (cmd.tag === "RemoveStyle") {
      if (typeof next === "string") next = {};
      delete next[cmd.name];
    }
  }
  return next;
};
export function spread(node: Element, props: Record<string, unknown> = {}, isSVG = false, skipChildren = false): Record<string, unknown> {
  const owner = getOwner();
  if (isInactiveOwner(owner)) return {};
  const projection = resolveProjection("spread");
  const owned = owner !== undefined && owner.state === "alive";
  const retainedNode = retainNode(projection, node, owned);
  const activeListeners = new Map<string, ActiveSpreadListener>();
  const prevProps: Record<string, unknown> = {};
  let disposed = false;
  const isDisposed = (): boolean => disposed || isInactiveOwner(owner);
  onCleanup(() => {
    disposed = true;
    const entries = [...activeListeners.values()];
    activeListeners.clear();
    try {
      if (entries.length > 0) unlistenIndividually(projection, retainedNode.id, entries);
    } finally {
      for (const entry of entries) entry.releaseHandler();
      retainedNode.release();
    }
  });
  if (!skipChildren) {
    insert(node, () => {
      let child = props.children;
      while (!isDisposed() && typeof child === "function") child = (child as () => unknown)();
      return isDisposed() ? undefined : child;
    });
  }
  if (isDisposed()) return prevProps;
  effect(() => {
    if (isDisposed()) return;
    const ref = props.ref;
    if (isDisposed()) return;
    if (typeof ref === "function") (ref as (element: Element) => void)(node);
  });
  if (isDisposed()) return prevProps;
  effect(() => {
    if (isDisposed()) return;
    const removedPropNames: string[] = [];
    for (const prop of Object.keys(prevProps)) {
      if (prop === "children" || prop === "ref") continue;
      const present = prop in props;
      if (isDisposed()) return;
      if (present) continue;
      removedPropNames.push(prop);
    }
    const nextPropKeys = Object.keys(props);
    if (isDisposed()) return;
    const nextPropEntries: Array<{ readonly prop: string; readonly value: unknown }> = [];
    for (const prop of nextPropKeys) {
      if (prop === "children" || prop === "ref") continue;
      const nextValue = props[prop];
      if (isDisposed()) return;
      nextPropEntries.push({ prop, value: nextValue });
    }
    if (isDisposed()) return;
    const commands: DomCommand[] = [];
    const unlisten: DomCommand[] = [];
    const unlistenRecords: PendingSpreadUnlisten[] = [];
    const pendingNewListeners: PendingSpreadListen[] = [];
    const pendingUpdates: PendingPropUpdate[] = [];
    let appliedSequence = false;
    try {
      for (const prop of removedPropNames) {
        const unlistenStart = unlisten.length;
        const commandStart = commands.length;
        emitAssignProp(projection, node, retainedNode.id, prop, null, prevProps[prop], isSVG, owned, commands, unlisten, activeListeners, unlistenRecords, pendingNewListeners);
        if (isDisposed()) return;
        pendingUpdates.push({ prop, isRemoval: true, storedValue: undefined, unlistenStart, unlistenEnd: unlisten.length, commandStart, commandEnd: commands.length });
      }
      for (const { prop, value: nextValue } of nextPropEntries) {
        const unlistenStart = unlisten.length;
        const commandStart = commands.length;
        const storedValue = emitAssignProp(projection, node, retainedNode.id, prop, nextValue, prevProps[prop], isSVG, owned, commands, unlisten, activeListeners, unlistenRecords, pendingNewListeners);
        if (isDisposed()) return;
        pendingUpdates.push({ prop, isRemoval: false, storedValue, unlistenStart, unlistenEnd: unlisten.length, commandStart, commandEnd: commands.length });
      }
      if (isDisposed()) return;
      const sequence = [...unlisten, ...commands];
      const inflightNode = retainNode(projection, node, true);
      let result: DomSequenceResult;
      try {
        result = projection.browser.applySequence(sequence);
        appliedSequence = true;
        const appliedCount = result.applied.length;
        const listenOffset = unlisten.length;
        if (isDisposed()) {
          for (let i = 0; i < unlistenRecords.length; i += 1) {
            if (i < appliedCount) {
              const record = unlistenRecords[i];
              if (activeListeners.get(record.prop) === record.entry) activeListeners.delete(record.prop);
              record.entry.releaseHandler();
            }
          }
          const rollbackEntries: ActiveSpreadListener[] = [...activeListeners.values()];
          activeListeners.clear();
          for (const pending of pendingNewListeners) {
            if (listenOffset + pending.commandIndex < appliedCount) {
              rollbackEntries.push(pending.entry);
            }
          }
          try {
            if (rollbackEntries.length > 0) unlistenIndividually(projection, retainedNode.id, rollbackEntries);
          } finally {
            for (const entry of rollbackEntries) entry.releaseHandler();
            for (const record of unlistenRecords) record.entry.releaseHandler();
            for (const pending of pendingNewListeners) pending.entry.releaseHandler();
          }
          return;
        }
        for (let i = 0; i < unlistenRecords.length; i += 1) {
          if (i < appliedCount) {
            const record = unlistenRecords[i];
            if (activeListeners.get(record.prop) === record.entry) activeListeners.delete(record.prop);
            record.entry.releaseHandler();
          }
        }
        for (const pending of pendingNewListeners) {
          if (listenOffset + pending.commandIndex < appliedCount) {
            activeListeners.set(pending.prop, pending.entry);
            if (pending.delegatedData) applyDelegatedData(node, pending.entry.name, pending.delegatedData);
          } else {
            pending.entry.releaseHandler();
          }
        }
        for (const update of pendingUpdates) {
          const hadUnlisten = update.unlistenEnd > update.unlistenStart;
          const hadCommands = update.commandEnd > update.commandStart;
          const allUnlistensApplied = update.unlistenEnd <= appliedCount;
          const allCommandsApplied = listenOffset + update.commandEnd <= appliedCount;
          const appliedCommandsEnd = Math.min(update.commandEnd, Math.max(update.commandStart, appliedCount - listenOffset));
          const hasPartialCommands = appliedCommandsEnd > update.commandStart && appliedCommandsEnd < update.commandEnd;
          if (update.isRemoval) {
            if (hadUnlisten && !allUnlistensApplied) continue;
            if (hadCommands && !allCommandsApplied) {
              if (hasPartialCommands && update.prop === "classList") {
                prevProps[update.prop] = applyPartialClassList(prevProps[update.prop], result.applied, listenOffset + update.commandStart, listenOffset + appliedCommandsEnd);
              } else if (hasPartialCommands && update.prop === "style") {
                prevProps[update.prop] = applyPartialStyle(prevProps[update.prop], result.applied, listenOffset + update.commandStart, listenOffset + appliedCommandsEnd);
              }
              continue;
            }
            if (!hadUnlisten && !hadCommands && listenOffset + update.commandStart > appliedCount) continue;
            delete prevProps[update.prop];
          } else if (hadCommands && allCommandsApplied && (!hadUnlisten || allUnlistensApplied)) {
            prevProps[update.prop] = update.storedValue;
          } else if (hadCommands && !allCommandsApplied && hasPartialCommands && update.prop === "classList") {
            prevProps[update.prop] = applyPartialClassList(prevProps[update.prop], result.applied, listenOffset + update.commandStart, listenOffset + appliedCommandsEnd);
          } else if (hadCommands && !allCommandsApplied && hasPartialCommands && update.prop === "style") {
            prevProps[update.prop] = applyPartialStyle(prevProps[update.prop], result.applied, listenOffset + update.commandStart, listenOffset + appliedCommandsEnd);
          } else if (hadUnlisten && allUnlistensApplied && hadCommands && !allCommandsApplied) {
            delete prevProps[update.prop];
          } else if (hadUnlisten && allUnlistensApplied && !hadCommands) {
            prevProps[update.prop] = update.storedValue;
          } else if (!hadUnlisten && !hadCommands && listenOffset + update.commandStart <= appliedCount) {
            prevProps[update.prop] = update.storedValue;
          }
        }
      } finally {
        inflightNode.release();
      }
      if (result.failure) throw new DomProjectionError(result.failure);
    } finally {
      if (!appliedSequence) {
        for (const pending of pendingNewListeners) pending.entry.releaseHandler();
      }
    }
  });
  return prevProps;
}
export function mergeProps<A extends Record<string, unknown>>(...sources: readonly (A | (() => A | undefined) | undefined)[]): A {
  const resolved = () => sources.map(source => typeof source === "function" ? (source as () => A | undefined)() : source);
  const target: Record<string, unknown> = {};
  const keys = new Set<string>();
  for (const source of resolved()) if (source) for (const key of Object.keys(source)) keys.add(key);
  for (const key of keys) {
    Object.defineProperty(target, key, {
      enumerable: true,
      get() {
        for (const source of resolved().reverse()) {
          const value = source?.[key as keyof A];
          if (value !== undefined) return value;
        }
        return undefined;
      },
    });
  }
  return target as A;
}
export function dynamicProperty<A extends Record<string, unknown>>(props: A, key: keyof A): A {
  const source = props[key];
  Object.defineProperty(props, key, { enumerable: true, get: () => typeof source === "function" ? (source as () => unknown)() : source });
  return props;
}
export const use = <A, R>(fn: (element: Element, value?: A) => R, element: Element, value?: A): R => fn(element, value);
export const createComponent = <A>(component: (props: A) => unknown, props: A): unknown => component(props);
export const memo = createMemo; export { createRoot, onCleanup };

const browserEventDomainRejectedRuntimeBrand = Symbol("basalt.browserEventDomainRejected");
export declare const browserEventDomainRejectedBrand: unique symbol;
export type BrowserEventDomainRejected<R> = Readonly<{
  readonly [browserEventDomainRejectedBrand]: true;
  readonly tag: "BrowserEventDomainRejected";
  readonly reason: R;
}>;
export function rejectBrowserEvent<R>(reason: R): BrowserEventDomainRejected<R> {
  const rejected = { tag: "BrowserEventDomainRejected" as const, reason };
  Object.defineProperty(rejected, browserEventDomainRejectedRuntimeBrand, { value: true, enumerable: false });
  return Object.freeze(rejected) as unknown as BrowserEventDomainRejected<R>;
}
export function isBrowserEventDomainRejected(value: unknown): value is BrowserEventDomainRejected<unknown> {
  return typeof value === "object"
    && value !== null
    && (value as Record<PropertyKey, unknown>)[browserEventDomainRejectedRuntimeBrand] === true
    && (value as { readonly tag?: unknown }).tag === "BrowserEventDomainRejected";
}

export interface BrowserEventSnapshot { readonly type: string; readonly timeStamp: number; }
export type EventValue<A> = { readonly resource: ResourceId; readonly owner: Owner; readonly basis: Basis; readonly payload: A; readonly observation: Observation<A> };
export type BrowserEventValue<A, E extends Event = Event> = EventValue<A> & {
  readonly readSetAcquisition: ReadSetAcquisition<A>;
  readonly eventSnapshot?: BrowserEventSnapshot;
};
export type BrowserEventRejected<A, R = never> =
  | UnknownResource
  | ReadSetAdoptionRejected<A>
  | ([R] extends [never] ? never : BrowserEventDomainRejected<R>);
export type BrowserEventConflicted<A> =
  | StaleBasis
  | ReadSetAdoptionConflicted<A>;
export type BrowserEventFailure<A> =
  | Readonly<{
      readonly tag: "BrowserEventReadSetFailure";
      readonly operation: "eventValue" | "dispatchBrowserEvent";
      readonly result: ReadSetAdoptionBoundaryFailed<A>;
    }>
  | Readonly<{
      readonly tag: "BrowserEventMalformedReadSet";
      readonly operation: "eventValue" | "dispatchBrowserEvent";
      readonly failure: ReadSetMalformed;
    }>
  | Readonly<{
      readonly tag: "BrowserEventAcquisitionFailure";
      readonly operation: "eventValue";
      readonly failure: UnknownResource;
    }>
  | Readonly<{
      readonly tag: "BrowserEventRuntimeFailure";
      readonly operation: "eventValue" | "dispatchBrowserEvent";
      readonly cause: Error;
    }>;
export type BrowserEventOutcome<A, E extends Event = Event, R = never> = Outcome<
  BrowserEventValue<A, E>,
  BrowserEventRejected<A, R>,
  BrowserEventConflicted<A>,
  BrowserEventFailure<A>
>;
export type BrowserEventOutcomeSink<A, E extends Event = Event, R = never> = (outcome: BrowserEventOutcome<A, E, R>) => void;
export interface BrowserEventInput<A, E extends Event = Event, R = never> {
  readonly resource: ResourceId;
  readonly readSetResources: ReadSetResourcePair;
  readonly owner?: Owner;
  readonly target: EventTarget;
  readonly eventName: string;
  readonly store: StoreSignal<Store<A>>;
  readonly nextState: (event: E) => A | BrowserEventDomainRejected<R>;
  readonly project: (store: Store<A>) => void;
  readonly receiveOutcome: BrowserEventOutcomeSink<A, E, R>;
}

const browserEventRoots = new WeakMap<Owner, Cleanup>();

const sameResourceId = (left: ResourceId, right: ResourceId): boolean =>
  left.kind === right.kind && left.name === right.name;

const browserEventMalformedReadSet = <A>(
  reason: ReadSetMalformed["reason"],
  actualReadCount: number,
  resources: readonly ResourceId[],
  proposalResource: ResourceId,
  violatedCondition: string,
): BoundaryFailed<BrowserEventFailure<A>> => Object.freeze({
  tag: "BoundaryFailed",
  failure: Object.freeze({
    tag: "BrowserEventMalformedReadSet",
    operation: "eventValue",
    failure: Object.freeze({
      tag: "MalformedReadSet",
      failingOperation: "readSetValidation",
      readIndex: null,
      reason,
      actualReadCount,
      resources,
      proposalResource,
      violatedCondition,
    }),
  }),
});

function eventValue<A, E extends Event, R = never>(input: BrowserEventInput<A, E, R>, store: Store<A>, owner: Owner, event?: E): BrowserEventOutcome<A, E, R> {
  const pair = input.readSetResources;
  const resources = Array.isArray(pair) ? [...pair] : [];
  if (!Array.isArray(pair) || pair.length !== 2) {
    return browserEventMalformedReadSet("ReadCountNotTwo", resources.length, resources, input.resource, "readSetResources is exactly [a, b]");
  }
  if (sameResourceId(pair[0], pair[1])) {
    return browserEventMalformedReadSet("DuplicateResource", 2, resources, input.resource, "readSetResources contains two distinct (kind, name) resources");
  }
  if (!sameResourceId(input.resource, pair[0])) {
    return browserEventMalformedReadSet("ProposalResourceMismatch", 2, resources, input.resource, "input.resource equals readSetResources[0]");
  }
  const acquisition = acquireReadSet<A>(store, pair);
  if (acquisition.tag === "Rejected") {
    return Object.freeze({
      tag: "BoundaryFailed",
      failure: Object.freeze({
        tag: "BrowserEventAcquisitionFailure",
        operation: "eventValue",
        failure: acquisition.reason,
      }),
    });
  }
  if (acquisition.tag !== "Applied") {
    return browserEventRuntimeFailure("eventValue", new Error("unexpected read set acquisition outcome"));
  }
  const first = acquisition.value.observations[0];
  return Object.freeze({
    tag: "Applied",
    value: Object.freeze({
      resource: input.resource,
      owner,
      basis: first.basis,
      payload: first.payload,
      observation: first,
      readSetAcquisition: acquisition.value,
      eventSnapshot: event ? Object.freeze({ type: event.type, timeStamp: event.timeStamp }) : undefined,
    }),
  });
}

function dispatchBrowserEvent<A, E extends Event, R = never>(input: BrowserEventInput<A, E, R>, owner: Owner, event: E): void {
  let dispatchResult: BrowserEventOutcome<A, E, R>;
  try {
    const current = input.store[0]();
    const observed = eventValue(input, current, owner, event);
    if (observed.tag !== "Applied") dispatchResult = observed;
    else {
      const next = input.nextState(event);
      if (isBrowserEventDomainRejected(next)) {
        dispatchResult = Object.freeze({ tag: "Rejected", reason: next as BrowserEventRejected<A, R> });
      } else {
        const command = commandOf(observed.value.observation, next as A);
        const handoff = createReadSetHandoff(observed.value.readSetAcquisition, command);
        const adoption = adoptReadSet(current, handoff);
        if (adoption.tag === "Rejected") dispatchResult = adoption;
        else if (adoption.tag === "Conflicted") dispatchResult = adoption;
        else if (adoption.tag === "BoundaryFailed") {
          dispatchResult = Object.freeze({
            tag: "BoundaryFailed",
            failure: Object.freeze({
              tag: "BrowserEventReadSetFailure",
              operation: "dispatchBrowserEvent",
              result: adoption.failure,
            }),
          });
        } else {
          const successor = adoption.value.store;
          if (!coherent(reconcile([withBasis(observed.value.basis)], worldOfStore(successor), 0n))) {
            dispatchResult = browserEventRuntimeFailure("dispatchBrowserEvent", new Error("Browser event reconciliation failed"));
          } else {
            input.project(successor);
            input.store[1](successor);
            dispatchResult = Object.freeze({ tag: "Applied", value: observed.value });
          }
        }
      }
    }
  } catch (error) {
    dispatchResult = browserEventRuntimeFailure("dispatchBrowserEvent", error);
  }
  input.receiveOutcome(dispatchResult);
}

export function listenBrowserEvent<A, E extends Event = Event, R = never>(input: BrowserEventInput<A, E, R>): BrowserEventOutcome<A, E, R> {
  try {
    const owner = input.owner ?? getOwner();
    if (!owner) return browserEventRuntimeFailure("eventValue", new Error("browser event requires an owner"));
    if (browserEventRoots.has(owner)) return browserEventRuntimeFailure("dispatchBrowserEvent", new Error(`browser event root already exists: owner-${owner.id}`));
    const initial = eventValue(input, input.store[0](), owner);
    if (initial.tag !== "Applied") return initial;
    const dispose = createRoot(rootDispose => {
      createEffect(() => { input.project(input.store[0]()); });
      const listener = (event: Event): void => dispatchBrowserEvent(input, owner, event as E);
      input.target.addEventListener(input.eventName, listener);
      onCleanup(() => {
        input.target.removeEventListener(input.eventName, listener);
        browserEventRoots.delete(owner);
      });
      return rootDispose;
    });
    browserEventRoots.set(owner, dispose);
    return initial;
  } catch (error) {
    return browserEventRuntimeFailure("dispatchBrowserEvent", error);
  }
}

export function disposeBrowserEventRoot(owner: Owner): Outcome<void, never, never, BrowserEventFailure<unknown>> {
  try {
    const dispose = browserEventRoots.get(owner);
    if (!dispose) return Object.freeze({ tag: "Applied", value: undefined });
    browserEventRoots.delete(owner);
    dispose();
    return Object.freeze({ tag: "Applied", value: undefined });
  } catch (error) {
    return browserEventRuntimeFailure("dispatchBrowserEvent", error);
  }
}

export type BrowserRequest =
  | { readonly tag: "Fetch"; readonly url: string; readonly init?: RequestInit; readonly responseBodyLimit?: bigint }
  | { readonly tag: "Timer"; readonly delay: number }
  | { readonly tag: "AnimationFrame" };
export type BrowserRequestAdapter = AsyncRequestAdapter<void>;
export interface BrowserHttpResponseLike {
  readonly status: number;
  readonly headers: { readonly entries: () => Iterable<readonly [string, string]> };
  readonly arrayBuffer: () => Promise<ArrayBuffer>;
}
export interface BrowserHttpRequestOptions {
  readonly method: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: Uint8Array;
  readonly signal: unknown;
}
export type BrowserHttpFetchLike = (target: string, options: BrowserHttpRequestOptions) => Promise<BrowserHttpResponseLike>;
export interface BrowserHttpAbortControllerLike {
  readonly signal: unknown;
  abort: () => void;
}
export interface BrowserHttpMonotonicClockPort {
  capability: () => networkEffect.MonotonicClockCapability;
  observe: () => networkEffect.MonotonicClockObservation | networkEffect.HostFailure;
  until?: (limit: bigint) => number | undefined;
}
export interface BrowserHttpCancellationPort {
  capability: () => networkEffect.CancellationCapability;
  request: (handle: networkEffect.ExecutionHandle) => undefined | networkEffect.HostFailure;
}
export interface BrowserHttpAdapterOptions {
  readonly fetch?: BrowserHttpFetchLike;
  readonly createAbortController?: () => BrowserHttpAbortControllerLike;
  readonly monotonicClock?: BrowserHttpMonotonicClockPort;
  readonly cancellation?: BrowserHttpCancellationPort;
}
export interface BrowserHttpUnknownExecution {
  readonly tag: "UnknownExecution";
  readonly handle: { readonly value: string };
}
export interface BrowserHttpAdapter {
  start(command: networkEffect.SendCommand): networkEffect.StartObservation;
  observe(started: networkEffect.StartedAttempt): networkEffect.HostObservation | BrowserHttpUnknownExecution;
  cancel(command: networkEffect.CancelCommand): networkEffect.HostObservation | BrowserHttpUnknownExecution;
  release(state: networkEffect.NetworkState, started: networkEffect.StartedAttempt): networkEffect.HostRecordDecision;
}
export interface BrowserRequestAdapterOptions {
  readonly createHttpAdapter?: (options: BrowserHttpAdapterOptions) => BrowserHttpAdapter;
}

type NetworkFetchExecution = {
  readonly tag: "NetworkFetch";
  readonly adapter: BrowserHttpAdapter;
  state: networkEffect.NetworkState;
  readonly started: networkEffect.StartedAttempt;
  observationTimer: ReturnType<typeof setTimeout> | undefined;
};
type BrowserExecution =
  | NetworkFetchExecution
  | { readonly tag: "Timer"; readonly timeout: ReturnType<typeof setTimeout> }
  | { readonly tag: "AnimationFrame"; readonly frame: number };
type BrowserRequestExecution = {
  readonly execution: BrowserExecution;
  readonly identity: RequestIdentity;
  readonly handle: ExecutionHandle;
  readonly receiveCompletion: AsyncRequestCompletionReceiver<void>;
};

const identityKey = (identity: RequestIdentity): string => `${identity.kind}:${identity.provenance}:${identity.revision}`;
const browserSignal = <A>(signal: AdapterSignal<A>): AdapterResult<AdapterSignal<A>, AdapterFailure> => Object.freeze({ tag: "appliedSignal", signal });
const startFailure = (identity: RequestIdentity, error: unknown): AdapterResult<AdapterSignal<void>, AdapterFailure> => Object.freeze({
  tag: "adapterFailed",
  failure: Object.freeze({ tag: "startAdapterFailure", identity, detail: String(error) }),
});
const handleFailure = (
  tag: "completionAdapterFailure" | "cancellationAdapterFailure",
  identity: RequestIdentity,
  handle: ExecutionHandle,
  error: unknown,
): AdapterResult<AdapterSignal<void>, AdapterFailure> => Object.freeze({
  tag: "adapterFailed",
  failure: Object.freeze({ tag, identity, handle, detail: String(error) }),
});
let utf8: TextEncoder | undefined;
const utf8Bytes = (value: string): Uint8Array => {
  utf8 ??= new TextEncoder();
  return utf8.encode(value);
};
const finiteRequestBody = (body: BodyInit | null | undefined): Uint8Array | undefined => {
  if (body === undefined || body === null) return new Uint8Array(0);
  if (typeof body === "string") return utf8Bytes(body);
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return utf8Bytes(body.toString());
  if (body instanceof ArrayBuffer) return new Uint8Array(body.slice(0));
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
  return undefined;
};
const finiteRequestHeaders = (headers: HeadersInit | undefined): readonly networkEffect.RawHeaderField[] => {
  if (headers === undefined) return Object.freeze([]);
  const entries: readonly (readonly [string, string])[] = Array.isArray(headers)
    ? headers
    : typeof Headers !== "undefined" && headers instanceof Headers
      ? Array.from(headers.entries())
      : Object.entries(headers);
  return Object.freeze(entries.map(([name, value]) => Object.freeze({ name, value: utf8Bytes(value) })));
};
const networkTerminalDetail = (terminal: networkEffect.NetworkTerminal): string => {
  if (terminal.outcome.tag === "Failed") return `${terminal.outcome.failure.stage}:${terminal.outcome.failure.cause.tag}`;
  return terminal.outcome.tag;
};
const sameAttemptIdentity = (left: networkEffect.AttemptIdentity, right: networkEffect.AttemptIdentity): boolean =>
  left.ordinal === right.ordinal
  && left.logical.kind === right.logical.kind
  && left.logical.provenance === right.logical.provenance
  && left.logical.revision === right.logical.revision;
const formatRetentionReason = (
  reason: Extract<networkEffect.HostRecordDecision, { readonly kind: "retain" }>["reasons"][number],
): string => {
  switch (reason.kind) {
    case "observationNotPreserved":
      return `${reason.kind}:${reason.observation}`;
    case "branchRoot":
    case "futureUse":
    case "outstandingEffect":
    case "outstandingSignal":
      return `${reason.kind}:${identityKey(reason.target.logical)}#${reason.target.ordinal}`;
    case "externalReobservation":
    case "activeBasis":
      return reason.kind;
  }
};
const releaseDecisionFailure = (
  state: networkEffect.NetworkState,
  started: networkEffect.StartedAttempt,
  decision: networkEffect.HostRecordDecision,
): string | undefined => {
  switch (decision.kind) {
    case "dematerialize":
      return undefined;
    case "retain": {
      const attempt = started.prepared.input.attempt;
      const settled = networkEffect.hostSettled(state, attempt);
      const deferredRelease = settled
        && decision.reasons.length > 0
        && decision.reasons.every(reason => reason.kind === "outstandingEffect" && sameAttemptIdentity(reason.target, attempt));
      if (deferredRelease) return undefined;
      const reasonDetail = decision.reasons.length === 0 ? "none" : decision.reasons.map(formatRetentionReason).join(",");
      return settled ? `HostRecordRetained:${reasonDetail}` : `HostRecordRetained:unsettled:${reasonDetail}`;
    }
    case "rejected":
      return `HostRecordReleaseRejected:${decision.missing}`;
    default: {
      const exhaustive: never = decision;
      return `HostRecordDecisionUnexpected:${String(exhaustive)}`;
    }
  }
};
let adapterEpochCounter = 0;
const DEFAULT_RESPONSE_BODY_LIMIT_BYTES = 16n * 1024n * 1024n;

const MAX_KNOWN_HANDLES = 4096;

export function createBrowserRequestAdapter(
  requests: ReadonlyMap<string, BrowserRequest>,
  options?: BrowserRequestAdapterOptions,
): BrowserRequestAdapter {
  const createHttpAdapter = options?.createHttpAdapter ?? ((adapterOptions: BrowserHttpAdapterOptions) => new FetchHttpAdapter(adapterOptions));
  const runtimeEpoch = `rt-${++adapterEpochCounter}`;
  let handleSequence = 0;
  const executions = new Map<string, BrowserRequestExecution>();
  const handleIdentities = new Map<string, RequestIdentity>();
  const rememberHandle = (handleValue: string, identity: RequestIdentity): void => {
    handleIdentities.delete(handleValue);
    handleIdentities.set(handleValue, identity);
    if (handleIdentities.size > MAX_KNOWN_HANDLES) {
      for (const candidate of handleIdentities.keys()) {
        if (!executions.has(candidate)) {
          handleIdentities.delete(candidate);
          if (handleIdentities.size <= MAX_KNOWN_HANDLES) break;
        }
      }
    }
  };
  const orphan = (handle: string, detail: string): void => {
    const identity = handleIdentities.get(handle) ?? Object.freeze({ kind: "unknown", provenance: handle, revision: 0n });
    recordDeliveryFailure(Object.freeze({ tag: "OrphanCompletion", identity, reason: "duplicate", detail }));
  };
  const complete = (handle: string): void => {
    const execution = executions.get(handle);
    if (!execution) {
      orphan(handle, "completion for a stale or duplicate handle");
      return;
    }
    executions.delete(handle);
    execution.receiveCompletion(browserSignal(Object.freeze({ tag: "completed", identity: execution.identity, handle: execution.handle, value: undefined })));
  };
  const fail = (handle: string, error: unknown): void => {
    const execution = executions.get(handle);
    if (!execution) {
      orphan(handle, "failure for a stale or duplicate handle");
      return;
    }
    executions.delete(handle);
    execution.receiveCompletion(handleFailure("completionAdapterFailure", execution.identity, execution.handle, error));
  };
  const observeNetwork = (handle: string): void => {
    const current = executions.get(handle);
    if (!current || current.execution.tag !== "NetworkFetch") return;
    const hostObservation = current.execution.adapter.observe(current.execution.started);
    if (hostObservation.tag === "UnknownExecution") {
      fail(handle, `UnknownExecution:${hostObservation.handle.value}`);
      return;
    }
    const transition = networkEffect.observe(current.execution.state, hostObservation);
    if (transition.tag === "Pending") {
      current.execution.state = transition.state;
      current.execution.observationTimer = setTimeout(() => observeNetwork(handle), 0);
      return;
    }
    if (transition.tag === "Terminal") {
      current.execution.state = transition.state;
      const releaseDecision = current.execution.adapter.release(transition.state, current.execution.started);
      const releaseFailure = releaseDecisionFailure(transition.state, current.execution.started, releaseDecision);
      if (transition.settled.terminal.outcome.tag === "Response") {
        if (releaseFailure !== undefined) fail(handle, releaseFailure);
        else complete(handle);
      } else {
        const terminalDetail = networkTerminalDetail(transition.settled.terminal);
        fail(handle, releaseFailure !== undefined ? `${terminalDetail};${releaseFailure}` : terminalDetail);
      }
      return;
    }
    fail(handle, `Network observation was ${transition.tag}`);
  };
  return {
    issue(command, receiveCompletion) {
      const key = identityKey(command.identity);
      const request = requests.get(key);
      if (!request) return startFailure(command.identity, `Browser request is unavailable: ${key}`);
      const handle = Object.freeze({ value: `${runtimeEpoch}:${++handleSequence}` });
      rememberHandle(handle.value, command.identity);
      try {
        if (request.tag === "Fetch") {
          const body = finiteRequestBody(request.init?.body);
          if (body === undefined) return startFailure(command.identity, "Fetch request body cannot be converted to finite bytes");
          const responseBodyLimit = request.responseBodyLimit ?? DEFAULT_RESPONSE_BODY_LIMIT_BYTES;
          const cancellationCapability: networkEffect.CancellationCapability = Object.freeze({
            identity: Object.freeze({ value: handle.value }),
          });
          const input: networkEffect.AttemptInput = Object.freeze({
            attempt: Object.freeze({ logical: command.identity, ordinal: 0n }),
            instruction: Object.freeze({
              method: request.init?.method ?? "GET",
              target: request.url,
              headers: finiteRequestHeaders(request.init?.headers),
              body,
            }),
            deadline: null,
            configuration: Object.freeze({
              requestBodyLimit: BigInt(body.length),
              responseBodyLimit,
              cancellation: cancellationCapability,
              monotonicClock: null,
            }),
          });
          const prepared = networkEffect.prepare(networkEffect.emptyNetworkState(), input);
          if (prepared.tag !== "Prepared") return startFailure(command.identity, prepared.failure.tag);
          const issued = networkEffect.sendCommand(prepared.state, prepared.prepared);
          if (issued.tag !== "CommandReady") return startFailure(command.identity, issued.failure.tag);
          const adapter = createHttpAdapter({
            createAbortController: () => new AbortController(),
            cancellation: {
              capability: () => cancellationCapability,
              request: () => undefined,
            },
          });
          const startObservation = adapter.start(issued.command);
          const started = networkEffect.observeStart(issued.state, prepared.prepared, startObservation);
          if (started.tag === "Terminal") return startFailure(command.identity, networkTerminalDetail(started.settled.terminal));
          if (started.tag !== "Started") return startFailure(command.identity, `Network start was ${started.tag}`);
          const execution: NetworkFetchExecution = {
            tag: "NetworkFetch",
            adapter,
            state: started.state,
            started: started.started,
            observationTimer: undefined,
          };
          executions.set(handle.value, { execution, identity: command.identity, handle, receiveCompletion });
          execution.observationTimer = setTimeout(() => observeNetwork(handle.value), 0);
        } else if (request.tag === "Timer") {
          executions.set(handle.value, { execution: { tag: "Timer", timeout: setTimeout(() => complete(handle.value), request.delay) }, identity: command.identity, handle, receiveCompletion });
        } else {
          executions.set(handle.value, { execution: { tag: "AnimationFrame", frame: requestAnimationFrame(() => complete(handle.value)) }, identity: command.identity, handle, receiveCompletion });
        }
        return browserSignal(Object.freeze({ tag: "started", identity: command.identity, handle }));
      } catch (error) {
        executions.delete(handle.value);
        return startFailure(command.identity, error);
      }
    },
    cancel(command) {
      const current = executions.get(command.handle.value);
      if (!current) {
        if (!command.handle.value.startsWith(`${runtimeEpoch}:`)) {
          recordDeliveryFailure(Object.freeze({ tag: "OrphanCompletion", identity: command.identity, reason: "foreign-runtime", detail: `handle ${command.handle.value} was not issued by this adapter` }));
        }
        return handleFailure("cancellationAdapterFailure", command.identity, command.handle, "Browser request is not running");
      }
      try {
        if (current.execution.tag === "NetworkFetch") {
          if (current.execution.observationTimer !== undefined) clearTimeout(current.execution.observationTimer);
          const cancellation = networkEffect.cancelCommand(current.execution.state, current.execution.started);
          if (cancellation.tag !== "CommandReady") {
            executions.delete(command.handle.value);
            return handleFailure("cancellationAdapterFailure", command.identity, command.handle, cancellation.failure.tag);
          }
          const hostObservation = current.execution.adapter.cancel(cancellation.command);
          if (hostObservation.tag === "UnknownExecution") {
            executions.delete(command.handle.value);
            return handleFailure("cancellationAdapterFailure", command.identity, command.handle, `UnknownExecution:${hostObservation.handle.value}`);
          }
          if (hostObservation.tag === "Pending") {
            executions.delete(command.handle.value);
            return handleFailure("cancellationAdapterFailure", command.identity, command.handle, "Pending");
          }
          const transition = networkEffect.observe(cancellation.state, hostObservation);
          executions.delete(command.handle.value);
          if (transition.tag === "Terminal") {
            current.execution.state = transition.state;
            const releaseDecision = current.execution.adapter.release(transition.state, current.execution.started);
            const releaseFailure = releaseDecisionFailure(transition.state, current.execution.started, releaseDecision);
            if (transition.settled.terminal.outcome.tag === "Cancelled") {
              if (releaseFailure !== undefined) {
                return handleFailure("cancellationAdapterFailure", command.identity, command.handle, releaseFailure);
              }
              return browserSignal(Object.freeze({ tag: "cancelledAtAdapter", identity: command.identity, handle: command.handle }));
            }
            const terminalDetail = networkTerminalDetail(transition.settled.terminal);
            return handleFailure(
              "cancellationAdapterFailure",
              command.identity,
              command.handle,
              releaseFailure !== undefined ? `${terminalDetail};${releaseFailure}` : terminalDetail,
            );
          }
          return handleFailure("cancellationAdapterFailure", command.identity, command.handle, `Network cancellation observation was ${transition.tag}`);
        } else if (current.execution.tag === "Timer") clearTimeout(current.execution.timeout);
        else cancelAnimationFrame(current.execution.frame);
        executions.delete(command.handle.value);
        return browserSignal(Object.freeze({ tag: "cancelledAtAdapter", identity: command.identity, handle: command.handle }));
      } catch (error) {
        executions.delete(command.handle.value);
        return handleFailure("cancellationAdapterFailure", command.identity, command.handle, error);
      }
    },
  };
}

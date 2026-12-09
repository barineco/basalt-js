import assert from "node:assert/strict";
import { observe, snapshotStore, storeEntries, type Command, type ResourceId, type Store } from "necoherence";
import {
  buildResidualReport,
  checkFootprint,
  createPermissionGraph,
  declareComputationPlaces,
  issueOrderPermission,
  validateOrderPermission,
  verifyOrderEquivalence,
  type ActualFootprint,
  type PermissionGraph,
  type ResidualItem,
  type StoreSnapshot,
} from "@barineco/basalt-reactive";

let failures = 0;
const check = (name: string, condition: boolean, detail: unknown): void => {
  if (condition) {
    console.log(`ok - ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL - ${name} :: ${JSON.stringify(detail, (_, value) => (typeof value === "bigint" ? `${value}n` : value))}`);
  }
};

const semantics = Object.freeze({ identifier: "reactive-order-permission", revision: "permission-tests" });
const resValue = Object.freeze({ kind: "test", name: "value" });
const resOther = Object.freeze({ kind: "test", name: "other" });
const resMissing = Object.freeze({ kind: "test", name: "missing" });

const declare = (graph: PermissionGraph, computationId: string, reads: readonly string[], writes: readonly string[], effectClass: "Pure" | "OrderedEffect" = "Pure"): PermissionGraph => {
  const result = declareComputationPlaces({
    graph,
    declaration: Object.freeze({
      computationId,
      readPlaces: new Set(reads),
      writePlaces: new Set(writes),
      effectClass,
    }),
  });
  if (result.tag !== "Applied") throw new Error(`declaration must apply: ${JSON.stringify(result)}`);
  return result.value;
};

const fixtureStore = (): Store<bigint> => {
  const admission = snapshotStore<bigint>([[resValue, { value: 0n }, 0n], [resOther, { value: 0n }, 0n]]);
  if (admission.tag !== "Accepted") throw new Error("test store fixture must be admitted");
  return admission.value;
};

const snapshot = (): StoreSnapshot<bigint> => {
  const store = fixtureStore();
  return Object.freeze({ stores: new Map([["test:value", store], ["test:other", store]]) });
};

const command = (resource: ResourceId, revision: bigint, intent: bigint): Command<bigint> =>
  Object.freeze({ intent, basis: Object.freeze({ resource, revision: Object.freeze({ value: revision }) }) });

const project = (snap: StoreSnapshot<bigint>) => {
  let total = 0n;
  for (const store of snap.stores.values()) for (const entry of storeEntries(store)) total += entry.payload as bigint;
  return { tag: "Applied" as const, value: total };
};

{
  let graph = createPermissionGraph(semantics);
  graph = declare(graph, "c-left", [], ["test:value"]);
  graph = declare(graph, "c-right", [], ["test:other"]);
  const underReport = verifyOrderEquivalence({
    graph,
    commands: {
      left: { computationId: "c-left", command: command(resValue, 0n, 1n) },
      right: { computationId: "c-right", command: command(resValue, 0n, 2n) },
    },
    storeSnapshot: snapshot(),
    project,
  });
  check("under-declared write is FootprintUnderReport",
    underReport.tag === "Rejected" && underReport.reason.tag === "FootprintUnderReport"
    && underReport.reason.computationId === "c-right"
    && underReport.reason.missingWrites.includes("test:value"),
    underReport);

  const unknown = checkFootprint("c-left", { readPlaces: new Set(), writePlaces: new Set(["test:value"]) }, null);
  check("unobserved footprint is FootprintUnknown",
    unknown.tag === "Rejected" && unknown.reason.tag === "FootprintUnknown",
    unknown);

  const issued = issueOrderPermission(graph, { left: "c-left", right: "c-right" });
  check("issue on current graph",
    issued.tag === "Applied" && issued.value.graphRevision === graph.revision,
    issued);
  const staleGraph = declare(graph, "c-third", [], ["test:third"]);
  const stale = validateOrderPermission(issued.tag === "Applied" ? issued.value : (() => { throw new Error("issue failed"); })(), staleGraph);
  check("stale graph version is StalePermission",
    stale.tag === "Rejected" && stale.reason.tag === "StalePermission"
    && stale.reason.permissionRevision === graph.revision
    && stale.reason.graphRevision === staleGraph.revision,
    stale);
}

{
  let graph = createPermissionGraph(semantics);
  graph = declare(graph, "c-left", [], ["test:value"]);
  graph = declare(graph, "c-right", [], ["test:value"]);
  const result = verifyOrderEquivalence({
    graph,
    commands: {
      left: { computationId: "c-left", command: command(resValue, 0n, 1n) },
      right: { computationId: "c-right", command: command(resValue, 0n, 2n) },
    },
    storeSnapshot: snapshot(),
    project,
  });
  check("shared write place is OrderedComputation",
    result.tag === "Rejected" && result.reason.tag === "OrderedComputation",
    result);
}

{
  let graph = createPermissionGraph(semantics);
  graph = declare(graph, "c-left", [], ["test:value"]);
  graph = declare(graph, "c-right", [], ["test:other"]);
  const issued = issueOrderPermission(graph, { left: "c-left", right: "c-right" });
  const nextGraph = declare(graph, "c-third", [], ["test:other"]);
  const stale = issued.tag === "Applied" ? validateOrderPermission(issued.value, nextGraph) : issued;
  check("adding a computation invalidates permission",
    stale.tag === "Rejected" && stale.reason.tag === "StalePermission",
    stale);
  const fresh = issueOrderPermission(nextGraph, { left: "c-left", right: "c-right" });
  const valid = fresh.tag === "Applied" ? validateOrderPermission(fresh.value, nextGraph) : fresh;
  check("reissued permission validates on new revision",
    valid.tag === "Applied" && valid.value.graphRevision === nextGraph.revision,
    valid);
}

{
  let graph = createPermissionGraph(semantics);
  graph = declare(graph, "c-left", [], ["test:value"]);
  graph = declare(graph, "c-right", [], ["test:other"]);
  const equivalent = verifyOrderEquivalence({
    graph,
    commands: {
      left: { computationId: "c-left", command: command(resValue, 0n, 1n) },
      right: { computationId: "c-right", command: command(resOther, 0n, 2n) },
    },
    storeSnapshot: snapshot(),
    project,
  });
  check("commuting pure pair is Applied with all-Equivalent report",
    equivalent.tag === "Applied"
    && equivalent.value.report.value.verdict === "Equivalent"
    && equivalent.value.report.failure.verdict === "Equivalent"
    && equivalent.value.report.trace.verdict === "Equivalent"
    && equivalent.value.permission.verdict === "Commutes",
    equivalent);

  graph = declare(graph, "c-missing", [], ["test:missing"]);
  const sameOrderFailure = verifyOrderEquivalence({
    graph,
    commands: {
      left: { computationId: "c-missing", command: command(resMissing, 0n, 1n) },
      right: { computationId: "c-right", command: command(resOther, 0n, 2n) },
    },
    storeSnapshot: snapshot(),
    project,
  });
  check("same failing command in both orders is classified as UpdateOutcomeFailure with Equivalent failure verdict",
    sameOrderFailure.tag === "Rejected"
    && sameOrderFailure.reason.tag === "UpdateOutcomeFailure"
    && sameOrderFailure.reason.report?.value.verdict === "NotEvaluated"
    && sameOrderFailure.reason.report?.failure.verdict === "Equivalent"
    && sameOrderFailure.reason.leftFailure?.failingCommand === "left"
    && sameOrderFailure.reason.leftFailure?.position === 0
    && sameOrderFailure.reason.rightFailure?.failingCommand === "left"
    && sameOrderFailure.reason.rightFailure?.position === 1,
    sameOrderFailure);

  const resMissing2 = Object.freeze({ kind: "test", name: "missing-2" });
  graph = declare(graph, "c-missing-2", [], ["test:missing-2"]);
  const divergent = verifyOrderEquivalence({
    graph,
    commands: {
      left: { computationId: "c-missing", command: command(resMissing, 0n, 1n) },
      right: { computationId: "c-missing-2", command: command(resMissing2, 0n, 2n) },
    },
    storeSnapshot: snapshot(),
    project,
  });
  check("different failing commands across orders are classified as OrderIndependenceMismatch with provenance",
    divergent.tag === "Rejected"
    && divergent.reason.tag === "OrderIndependenceMismatch"
    && divergent.reason.dimension === "failure"
    && divergent.reason.report.value.verdict === "NotEvaluated"
    && divergent.reason.report.failure.verdict === "Divergent"
    && divergent.reason.leftFailure?.failingCommand === "left"
    && divergent.reason.rightFailure?.failingCommand === "right",
    divergent);
}

{
  let graph = createPermissionGraph(semantics);
  graph = declare(graph, "c-left", [], ["test:value"]);
  graph = declare(graph, "c-effect", [], ["test:other"], "OrderedEffect");
  const storeSnap = snapshot();
  const result = verifyOrderEquivalence({
    graph,
    commands: {
      left: { computationId: "c-left", command: command(resValue, 0n, 1n) },
      right: { computationId: "c-effect", command: command(resOther, 0n, 2n) },
    },
    storeSnapshot: storeSnap,
    project,
  });
  check("OrderedEffect computation is not executed twice",
    result.tag === "Rejected" && result.reason.tag === "EffectNotRepeatable"
    && result.reason.computationId === "c-effect",
    result);
  const valueStore = storeSnap.stores.get("test:value");
  const otherStore = storeSnap.stores.get("test:other");
  const observedValue = valueStore ? observe(valueStore, resValue) : undefined;
  const observedOther = otherStore ? observe(otherStore, resOther) : undefined;
  check("snapshot stores unchanged",
    observedValue?.tag === "Found" && observedValue.payload === 0n && observedValue.revision.value === 0n
    && observedOther?.tag === "Found" && observedOther.payload === 0n && observedOther.revision.value === 0n,
    { observedValue, observedOther });
}

{
  const items: ResidualItem[] = [
    Object.freeze({ subject: "declared-computations", status: "measured", detail: "footprint containment checked" }),
    Object.freeze({ subject: "adapter-internals", status: "unanalyzable", detail: "outside TypeScript analysis scope" }),
    Object.freeze({ subject: "permission-versioning", status: "measured", detail: "graphRevision validated" }),
  ];
  const report = buildResidualReport(items);
  check("measured and unanalyzable are separate results",
    report.measured.length === 2 && report.unanalyzable.length === 1
    && report.unanalyzable[0].subject === "adapter-internals",
    report);
}

if (failures > 0) {
  console.log(`reactive permission: ${failures} case(s) failed`);
  process.exit(1);
}
console.log("reactive permission: 6 witness cases passed");

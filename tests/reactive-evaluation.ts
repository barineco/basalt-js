import assert from "node:assert/strict";
import {
  type EvaluationFailure,
  type LifecycleFailure,
  batch,
  createContext,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  drainEvaluationDiagnostics,
  drainLifecycleDiagnostics,
  getOwner,
  onCleanup,
  provideContext,
  untrack,
  useContext,
} from "@barineco/basalt-reactive";

const tags = (failures: readonly EvaluationFailure[] | readonly LifecycleFailure[]): string => failures.map(f => f.tag).join(",");
let evalCases = 0;
let lifetimeCases = 0;
const passEval = (): void => { evalCases += 1; };
const passLifetime = (): void => { lifetimeCases += 1; };

{
  const [a, setA] = createSignal(1);
  const c = createMemo(() => a() * 10);
  const b = createMemo(() => a() + 1);
  const seen: number[][] = [];
  createEffect(() => { seen.push([a(), b(), c()]); });
  setA(2);
  assert.deepEqual(seen, [[1, 2, 10], [2, 3, 20]], "diamond must publish a single settled generation");
  passEval();
}
{
  const [a, setA] = createSignal(1);
  const b = createMemo(() => a() + 1);
  const d = createMemo(() => b() * 2);
  const seen: number[] = [];
  createEffect(() => { seen.push(d()); });
  setA(5);
  assert.deepEqual(seen, [4, 12], "multi-stage memo must settle before publication");
  passEval();
}

{
  const [flag, setFlag] = createSignal(true);
  const [x, setX] = createSignal(1);
  const [y, setY] = createSignal(10);
  let evaluations = 0;
  const picked = createMemo(() => { evaluations += 1; return flag() ? x() : y(); });
  assert.equal(picked(), 1);
  assert.equal(evaluations, 1);
  setFlag(false);
  assert.equal(picked(), 10);
  assert.equal(evaluations, 2);
  setX(99);
  assert.equal(picked(), 10, "released dependency must not trigger re-derivation");
  assert.equal(evaluations, 2);
  passEval();
}
{
  const [n, setN] = createSignal(1);
  const parity = createMemo(() => n() % 2);
  let downstream = 0;
  createEffect(() => { parity(); downstream += 1; });
  setN(3);
  assert.equal(downstream, 1, "equal memo value must suppress downstream notification");
  setN(4);
  assert.equal(downstream, 2);
  passEval();
}

{
  let evaluations = 0;
  const m = createMemo(() => { evaluations += 1; return 7; });
  assert.equal(evaluations, 0, "createMemo must not evaluate eagerly");
  assert.equal(m(), 7);
  assert.equal(evaluations, 1, "first read derives exactly once");
  assert.equal(m(), 7);
  assert.equal(evaluations, 1);
  passEval();
}

{
  const [a, setA] = createSignal(1);
  const b = createMemo(() => a() + 1);
  let readInside = 0;
  const seen: number[] = [];
  createEffect(() => { seen.push(b()); });
  batch(() => {
    setA(5);
    readInside = b();
  });
  assert.equal(readInside, 6, "explicit read inside batch must see settled value");
  assert.deepEqual(seen, [2, 6], "batch publishes once at the outer boundary");
  passEval();
}
{
  const [a, setA] = createSignal(0);
  const seen: number[] = [];
  createEffect(() => { seen.push(a()); });
  assert.throws(() => batch(() => { setA(1); throw new Error("abort"); }), /abort/);
  assert.deepEqual(seen, [0], "aborted batch must retain pending notifications");
  setA(2);
  assert.deepEqual(seen, [0, 2], "retained pending runs at the next flush boundary");
  passEval();
}
{
  const [a, setA] = createSignal(0);
  const seen: number[] = [];
  createEffect(() => { seen.push(a()); });
  batch(() => { batch(() => { setA(1); }); setA(2); });
  assert.deepEqual(seen, [0, 2], "nested batch publishes once at the outermost boundary");
  passEval();
}

{
  const [a, setA] = createSignal(0);
  const [b, setB] = createSignal(0);
  createRoot(dispose => {
    createEffect(() => { const v = a(); if (v > 0) setB(v + 1); });
    createEffect(() => { const v = b(); if (v > 0) setA(v + 1); });
    drainEvaluationDiagnostics();
    setA(1);
    const failures = drainEvaluationDiagnostics();
    assert.ok(
      failures.some(f => f.tag === "EvaluationBoundExceeded"),
      `ping-pong writes must end in EvaluationBoundExceeded, got ${tags(failures)}`,
    );
    dispose();
  });
  passEval();
}
{
  const [a, setA] = createSignal(0);
  const b: () => number = createMemo((): number => b0() + a());
  const b0: () => number = createMemo((): number => b());
  drainEvaluationDiagnostics();
  assert.throws(() => b(), Error);
  const failures = drainEvaluationDiagnostics();
  assert.ok(failures.some(f => f.tag === "EvaluationCycle"), `mutual memo cycle must record EvaluationCycle, got ${tags(failures)}`);
  passEval();
}
{
  drainEvaluationDiagnostics();
  const [a, setA] = createSignal(0);
  for (let i = 0; i < 1100; i += 1) createEffect(() => { a(); });
  setA(1);
  const failures = drainEvaluationDiagnostics();
  assert.ok(failures.some(f => f.tag === "EvaluationCapacityExceeded"), `pending overflow must record EvaluationCapacityExceeded, got ${tags(failures)}`);
  passEval();
}

{
  drainEvaluationDiagnostics();
  const [a, setA] = createSignal(0);
  const [b, setB] = createSignal(0);
  const seen: number[] = [];
  const seenB: number[] = [];
  let fail = false;
  createRoot(dispose => {
    createEffect(() => { a(); if (fail) throw new Error("sink-1 fails"); });
    createEffect(() => { seen.push(a()); });
    createEffect(() => { seenB.push(b()); });
    fail = true;
    setA(1);
    let failures = drainEvaluationDiagnostics();
    const first = failures.find(f => f.tag === "SubscriberFailure");
    assert.ok(first && first.tag === "SubscriberFailure", "subscriber failure must be recorded");
    assert.equal(first.unprocessed, 1, "remaining independent sink count is recorded at failure time");
    assert.deepEqual(seen, [0, 1], "throwing sink must not block subsequent independent sinks");
    setB(10);
    assert.deepEqual(seenB, [0, 10], "unrelated signal flush must not be wedged by prior sink failure");
    setA(2);
    assert.deepEqual(seen, [0, 1, 2], "subsequent flushes continue to deliver to independent sinks");
    failures = drainEvaluationDiagnostics();
    const second = failures.find(f => f.tag === "SubscriberFailure");
    assert.ok(second && second.tag === "SubscriberFailure", "failing sink still records its own failure on re-trigger");
    dispose();
  });
  passEval();
}

{
  drainLifecycleDiagnostics();
  const ctx = createContext("default");
  const [a, setA] = createSignal(0);
  const seen: string[] = [];
  createRoot(() => {
    provideContext(ctx, "A");
    createEffect(() => { a(); seen.push(useContext(ctx)); });
  });
  createRoot(() => {
    provideContext(ctx, "B");
    createEffect(() => setA(1));
  });
  assert.deepEqual(seen, ["A", "A"], "sink must re-run under its recorded owner's scope, not the ambient owner");
  passLifetime();
}

{
  const [a, setA] = createSignal(0);
  const runs: string[] = [];
  const cleanups: string[] = [];
  createRoot(dispose => {
    createEffect(() => {
      const gen = a();
      runs.push(`outer-${gen}`);
      onCleanup(() => cleanups.push(`outer-cleanup-${gen}`));
      createEffect(() => {
        runs.push(`inner-${gen}`);
        onCleanup(() => cleanups.push(`inner-cleanup-${gen}`));
      });
    });
    setA(1);
    dispose();
  });
  assert.deepEqual(runs, ["outer-0", "inner-0", "outer-1", "inner-1"], "each evaluation round spawns a fresh generation");
  assert.deepEqual(
    cleanups,
    ["inner-cleanup-0", "outer-cleanup-0", "inner-cleanup-1", "outer-cleanup-1"],
    "old generation is retired before re-run and the new generation dies with the root",
  );
  passLifetime();
}

{
  drainLifecycleDiagnostics();
  const partial: string[] = [];
  assert.throws(
    () => createRoot(() => { onCleanup(() => partial.push("partial")); throw new Error("root boom"); }),
    /root boom/,
  );
  let failures = drainLifecycleDiagnostics();
  assert.ok(failures.some(f => f.tag === "RootConstructionFailure"), `root construction failure must be recorded, got ${tags(failures)}`);
  assert.deepEqual(partial, ["partial"], "half-built owner's cleanups must run on construction failure");
  assert.throws(
    () => createRoot(() => createEffect(() => { throw new Error("init boom"); })),
    /init boom/,
  );
  failures = drainLifecycleDiagnostics();
  assert.ok(failures.some(f => f.tag === "SinkInitialRunFailure"), `initial effect failure must be recorded, got ${tags(failures)}`);
  passLifetime();
}

{
  drainLifecycleDiagnostics();
  const log: string[] = [];
  createRoot(dispose => {
    onCleanup(() => log.push("c2-ran"));
    onCleanup(() => { throw new Error("c1 boom"); });
    dispose();
  });
  const failures = drainLifecycleDiagnostics();
  assert.deepEqual(log, ["c2-ran"], "remaining cleanups must still be attempted after a failure");
  assert.ok(failures.some(f => f.tag === "CleanupFailure"), `cleanup failure must be recorded, got ${tags(failures)}`);
  passLifetime();
}

{
  drainLifecycleDiagnostics();
  let ran = false;
  onCleanup(() => { ran = true; });
  let failures = drainLifecycleDiagnostics();
  assert.ok(failures.some(f => f.tag === "UnownedCleanup" && f.reason === "no-owner"), `owner-less cleanup must be recorded, got ${tags(failures)}`);
  assert.equal(ran, false, "unowned cleanup is recorded as a diagnostic, not executed");
  let immediate = false;
  createRoot(dispose => {
    onCleanup(() => onCleanup(() => { immediate = true; }));
    dispose();
  });
  failures = drainLifecycleDiagnostics();
  assert.equal(immediate, true, "registration during disposal executes immediately");
  assert.ok(failures.some(f => f.tag === "DisposalRegistration"), `disposal registration must be recorded, got ${tags(failures)}`);
  createRoot(dispose => { dispose(); dispose(); });
  assert.ok(drainLifecycleDiagnostics().some(f => f.tag === "DoubleDisposal"), "second dispose must record DoubleDisposal");
  passLifetime();
}

{
  drainLifecycleDiagnostics();
  const ctx = createContext("base");
  const reads: string[] = [];
  createRoot(() => {
    const un1 = provideContext(ctx, "v1");
    const un2 = provideContext(ctx, "v2");
    reads.push(useContext(ctx));
    un2();
    reads.push(useContext(ctx));
    un1();
    reads.push(useContext(ctx));
  });
  assert.deepEqual(reads, ["v2", "v1", "base"], "unprovide restores the previous value in reverse registration order");
  passLifetime();
}

{
  drainLifecycleDiagnostics();
  const [a, setA] = createSignal(0);
  let runs = 0;
  let returnedCleanupRan = 0;
  let innerCleanupRan = 0;
  createRoot(dispose => {
    createEffect(() => {
      runs += 1;
      a();
      onCleanup(() => { innerCleanupRan += 1; });
      dispose();
      return () => { returnedCleanupRan += 1; };
    });
  });
  setA(1);
  assert.equal(runs, 1, "disposed sink must not re-run after dispose during initial run");
  assert.equal(returnedCleanupRan, 1, "returned cleanup must execute when sink is disposed during run");
  assert.equal(innerCleanupRan, 1, "scope cleanup must execute once when sink is disposed during run");
  const failures = drainLifecycleDiagnostics();
  assert.equal(failures.filter(f => f.tag === "DoubleDisposal").length, 0, "dispose during run must not cause DoubleDisposal");
  passLifetime();
}

{
  drainLifecycleDiagnostics();
  const [a, setA] = createSignal(0);
  let runs = 0;
  let cleanupRuns = 0;
  createRoot(dispose => {
    createEffect(() => {
      runs += 1;
      a();
      return () => {
        cleanupRuns += 1;
        dispose();
      };
    });
  });
  setA(1);
  assert.equal(cleanupRuns, 1, "previous cleanup calling dispose must execute exactly once");
  assert.equal(runs, 1, "sink disposed during previous cleanup must not execute sink.run again");
  const failures = drainLifecycleDiagnostics();
  assert.equal(failures.filter(f => f.tag === "DoubleDisposal").length, 0, "dispose during previous cleanup must not cause DoubleDisposal");
  passLifetime();
}

{
  drainEvaluationDiagnostics();
  const [n, setN] = createSignal(0);
  const boom = new Error("derived boom");
  const guarded = createMemo(() => {
    if (n() === 0) throw boom;
    return n() * 10;
  });
  const sibling = createMemo(() => n() + 1);
  const seenSibling: number[] = [];
  createRoot(dispose => {
    createEffect(() => { seenSibling.push(sibling()); });
    assert.throws(() => guarded(), error => error === boom);
    assert.throws(() => guarded(), error => error === boom);
    setN(3);
    assert.equal(guarded(), 30, "derived memo recovers to ready once upstream changes");
    assert.deepEqual(seenSibling, [1, 4], "sibling memo propagation is not aborted by a failing memo");
    dispose();
  });
  passEval();
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const [tracked, setTracked] = createSignal(1);
  const [hidden, setHidden] = createSignal(10);
  const seen: number[] = [];
  createRoot(dispose => {
    createEffect(() => {
      const value = tracked() + untrack(() => hidden());
      seen.push(value);
    });
    setHidden(20);
    assert.deepEqual(seen, [11], "untrack must suppress signal subscription");
    setTracked(2);
    assert.deepEqual(seen, [11, 22], "tracked read re-runs and observes latest untracked value");
    dispose();
  });

  const [source, setSource] = createSignal(2);
  const [trigger, setTrigger] = createSignal(0);
  let memoRuns = 0;
  const derived = createMemo(() => {
    memoRuns += 1;
    return source() * 10;
  });
  setSource(4);
  assert.equal(memoRuns, 0, "memo stays lazy before first untracked read");
  const effectSnapshots: number[] = [];
  const outerMemo = createMemo(() => trigger() + untrack(() => derived()));
  createRoot(dispose => {
    createEffect(() => {
      trigger();
      effectSnapshots.push(untrack(() => derived()));
    });
    assert.equal(memoRuns, 1, "untracked read settles uninitialized memo once");
    assert.deepEqual(effectSnapshots, [40]);
    assert.equal(outerMemo(), 40);
    setSource(5);
    assert.equal(derived(), 50, "memo retains its own upstream dependency when initialized inside untrack");
    assert.equal(memoRuns, 2);
    assert.deepEqual(effectSnapshots, [40], "outer effect must not subscribe to memo read inside untrack");
    assert.equal(outerMemo(), 40, "outer memo must not subscribe to memo read inside untrack");
    setTrigger(1);
    assert.deepEqual(effectSnapshots, [40, 50]);
    assert.equal(outerMemo(), 51);
    dispose();
  });

  const [afterErrorTracked, setAfterErrorTracked] = createSignal(1);
  const [insideErrorUntracked, setInsideErrorUntracked] = createSignal(100);
  const errorRuns: number[] = [];
  createRoot(dispose => {
    createEffect(() => {
      try {
        untrack(() => {
          insideErrorUntracked();
          throw new Error("untrack boom");
        });
      } catch (error) {
        assert.ok(error instanceof Error && error.message === "untrack boom");
      }
      errorRuns.push(afterErrorTracked());
    });
    setInsideErrorUntracked(200);
    assert.deepEqual(errorRuns, [1], "signal read before exception inside untrack must stay untracked");
    setAfterErrorTracked(2);
    assert.deepEqual(errorRuns, [1, 2], "activeReader must be restored after exception inside untrack");
    dispose();
  });

  const [u1, setU1] = createSignal(1);
  const [u2, setU2] = createSignal(2);
  const [u3, setU3] = createSignal(3);
  const [outerSignal, setOuterSignal] = createSignal(10);
  const nestedSeen: number[] = [];
  createRoot(dispose => {
    createEffect(() => {
      const part = untrack(() => {
        const first = u1();
        const second = untrack(() => u2());
        const third = u3();
        return first + second + third;
      });
      nestedSeen.push(part + outerSignal());
    });
    setU1(10);
    setU2(20);
    setU3(30);
    assert.deepEqual(nestedSeen, [16], "nested untrack must keep outer untrack silent after inner exits");
    setOuterSignal(100);
    assert.deepEqual(nestedSeen, [16, 160], "outer activeReader must be restored after outer untrack exits");
    dispose();
  });

  const ctx = createContext("fallback");
  const [gen, setGen] = createSignal(0);
  const ctxSeen: string[] = [];
  const cleanupLog: number[] = [];
  createRoot(dispose => {
    provideContext(ctx, "owned");
    createEffect(() => {
      const current = gen();
      const outerOwner = getOwner();
      assert.ok(outerOwner !== undefined);
      untrack(() => {
        assert.equal(getOwner(), outerOwner, "untrack must preserve activeOwner");
        ctxSeen.push(useContext(ctx));
        onCleanup(() => { cleanupLog.push(current); });
      });
    });
    setGen(1);
    dispose();
  });
  assert.deepEqual(ctxSeen, ["owned", "owned"], "useContext inside untrack reads ambient owner context");
  assert.deepEqual(cleanupLog, [0, 1], "onCleanup inside untrack registers on activeOwner");
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  passEval();
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const [flag, setFlag] = createSignal(true);
  const [left, setLeft] = createSignal(10);
  const [right, setRight] = createSignal(20);
  const [gate, setGate] = createSignal(0);
  let dynRuns = 0;
  const branch = createMemo(() => {
    dynRuns += 1;
    return flag() ? left() : right();
  });
  const stageTwo = createMemo(() => branch() + 1);
  const observed: number[] = [];
  let inBatchValue = 0;
  createRoot(dispose => {
    createEffect(() => {
      gate();
      observed.push(untrack(() => stageTwo()));
    });
    assert.deepEqual(observed, [11]);
    assert.equal(dynRuns, 1);
    batch(() => {
      setFlag(false);
      setRight(30);
      inBatchValue = untrack(() => stageTwo());
    });
    assert.equal(inBatchValue, 31, "dirty multi-stage memo must re-settle inside untrack during batch");
    assert.deepEqual(observed, [11], "outer effect must stay unsubscribed after dirty memo re-settle");
    const runsAfterSwitch = dynRuns;
    setLeft(999);
    assert.equal(dynRuns, runsAfterSwitch, "released branch dep must not re-derive memo settled under untrack");
    setRight(40);
    assert.equal(stageTwo(), 41, "active branch dep continues updating memo");
    assert.deepEqual(observed, [11]);
    setGate(1);
    assert.deepEqual(observed, [11, 41]);
    dispose();
  });
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  passEval();
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const [value, setValue] = createSignal(0);
  const [gate, setGate] = createSignal(0);
  const boom = new Error("untrack failed memo");
  const flaky = createMemo(() => {
    if (value() === 0) throw boom;
    return value() * 3;
  });
  const results: Array<number | string> = [];
  createRoot(dispose => {
    createEffect(() => {
      try {
        results.push(untrack(() => flaky()));
      } catch (error) {
        assert.equal(error, boom);
        results.push("failed");
      }
      gate();
    });
    assert.deepEqual(results, ["failed"]);
    const failures = drainEvaluationDiagnostics();
    assert.ok(failures.some(f => f.tag === "SubscriberFailure"), `failed memo in untrack must record SubscriberFailure, got ${tags(failures)}`);
    setValue(7);
    assert.equal(flaky(), 21, "failed memo initialized inside untrack recovers when upstream changes");
    assert.deepEqual(results, ["failed"], "outer effect must not subscribe to failed memo read inside untrack");
    setGate(1);
    assert.deepEqual(results, ["failed", 21], "activeReader restored after failed memo throw inside untrack");
    dispose();
  });
  assert.deepEqual(drainEvaluationDiagnostics(), []);
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  passEval();
}

{
  drainEvaluationDiagnostics();
  drainLifecycleDiagnostics();
  const topA: () => number = createMemo((): number => topB() + 1);
  const topB: () => number = createMemo((): number => topA() + 1);
  assert.throws(() => untrack(() => topA()), Error);
  const topFailures = drainEvaluationDiagnostics();
  assert.ok(topFailures.some(f => f.tag === "EvaluationCycle"), `top-level untrack cycle must record EvaluationCycle, got ${tags(topFailures)}`);

  const innerA: () => number = createMemo((): number => innerB() + 1);
  const innerB: () => number = createMemo((): number => innerA() + 1);
  const [gate, setGate] = createSignal(0);
  const runs: number[] = [];
  createRoot(dispose => {
    createEffect(() => {
      assert.throws(() => untrack(() => innerA()), Error);
      runs.push(gate());
    });
    assert.deepEqual(runs, [0]);
    setGate(1);
    assert.deepEqual(runs, [0, 1], "activeReader must be restored after cycle throw inside untrack");
    dispose();
  });
  assert.deepEqual(drainLifecycleDiagnostics(), []);
  passEval();
}

console.log(`reactive evaluation: ${evalCases} witness cases passed`);
console.log(`reactive lifetime: ${lifetimeCases} witness cases passed`);

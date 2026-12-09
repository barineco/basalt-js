import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createBrowserRequestAdapter, type BrowserHttpAdapter } from "@barineco/basalt-dom";
import { networkEffect, type AdapterResult, type AdapterSignal, type AdapterFailure } from "necoherence";
import { FetchHttpAdapter } from "necoherence-http-adapter";

const server = createServer();
const peerCounts = {
  direct: 0,
  basalt: 0,
  basaltDefaultLimit: 0,
  basaltNonFiniteBody: 0,
  basaltRoundtrip: 0,
  basaltCancel: 0,
};
let observedRoundtripBody = new Uint8Array(0);
let observedRoundtripHeader: string | undefined;
const pendingCancelResponses: ServerResponse[] = [];

server.on("request", (request, response) => {
  if (request.url === "/direct") peerCounts.direct += 1;
  if (request.url === "/basalt") peerCounts.basalt += 1;
  if (request.url === "/basalt-default-limit") peerCounts.basaltDefaultLimit += 1;
  if (request.url === "/basalt-non-finite-body") peerCounts.basaltNonFiniteBody += 1;
  if (request.url === "/basalt-roundtrip") {
    peerCounts.basaltRoundtrip += 1;
    const headerValue = request.headers["x-basalt-trace"];
    observedRoundtripHeader = Array.isArray(headerValue) ? headerValue.join(",") : headerValue;
    const chunks: Buffer[] = [];
    request.on("data", chunk => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); });
    request.on("end", () => {
      observedRoundtripBody = new Uint8Array(Buffer.concat(chunks));
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end();
    });
    return;
  }
  if (request.url === "/basalt-cancel") {
    peerCounts.basaltCancel += 1;
    request.resume();
    pendingCancelResponses.push(response);
    return;
  }
  request.resume();
  request.on("end", () => {
    response.writeHead(200, { "content-type": "application/octet-stream" });
    response.end();
  });
});

await new Promise<void>((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});

try {
  const address = server.address() as AddressInfo;
  const identity = Object.freeze({ kind: "network", provenance: "basalt-consumer", revision: 0n });
  const instruction = Object.freeze({
    method: "GET",
    target: `http://127.0.0.1:${address.port}/direct`,
    headers: Object.freeze([]),
    body: new Uint8Array(0),
  });
  const prepared = networkEffect.prepare(networkEffect.emptyNetworkState(), Object.freeze({
    attempt: Object.freeze({ logical: identity, ordinal: 0n }),
    instruction,
    deadline: null,
    configuration: Object.freeze({
      requestBodyLimit: 0n,
      responseBodyLimit: 1024n,
      cancellation: null,
      monotonicClock: null,
    }),
  }));
  if (prepared.tag !== "Prepared") throw new Error("prepare failed");
  assert.equal(prepared.tag, "Prepared");

  const issued = networkEffect.sendCommand(prepared.state, prepared.prepared);
  if (issued.tag !== "CommandReady") throw new Error("send command failed");
  assert.equal(issued.tag, "CommandReady");
  let issuedCommandCount = 0;
  issuedCommandCount += 1;

  const transport = new FetchHttpAdapter({
    fetch: async (target, options) => {
      const init: RequestInit = {
        method: options.method,
        headers: options.headers as HeadersInit,
        signal: options.signal as AbortSignal,
      };
      if (options.body.length > 0) init.body = options.body as BodyInit;
      const response = await globalThis.fetch(target, init);
      return { status: response.status, headers: response.headers, arrayBuffer: () => response.arrayBuffer() };
    },
    createAbortController: () => new AbortController(),
  });
  const hostStart = transport.start(issued.command);
  if (hostStart.tag !== "Started") throw new Error("host start failed");
  assert.equal(hostStart.tag, "Started");
  const started = networkEffect.observeStart(issued.state, prepared.prepared, hostStart);
  if (started.tag !== "Started") throw new Error("start observation failed");
  assert.equal(started.tag, "Started");

  let hostObservation = transport.observe(started.started);
  while (hostObservation.tag === "Pending") {
    await new Promise<void>(resolve => setTimeout(resolve, 1));
    hostObservation = transport.observe(started.started);
  }
  if (hostObservation.tag === "UnknownExecution") throw new Error("unexpected unknown execution");
  const terminal = networkEffect.observe(started.state, hostObservation);
  if (terminal.tag !== "Terminal") throw new Error("terminal observation failed");
  assert.equal(terminal.tag, "Terminal");
  assert.equal(terminal.settled.terminal.outcome.tag, "Response");
  assert.deepEqual(terminal.settled.terminal.effect, { tag: "Unknown", reason: "ProtocolWitnessMissing" });
  transport.release(terminal.state, started.started);

  const read = networkEffect.readNetworkState(terminal.state);
  if (read.tag !== "Read") throw new Error("network state read failed");
  assert.equal(read.tag, "Read");
  const networkAttemptCount = networkEffect.networkAttempts(read.state).length;
  const peerReceivedCount = peerCounts.direct;
  assert.equal(networkAttemptCount, 1);
  assert.equal(issuedCommandCount, 1);
  assert.equal(peerReceivedCount, 1);
  assert.ok(peerReceivedCount <= issuedCommandCount);

  let basaltReleaseCount = 0;
  let basaltReleaseDecision: networkEffect.HostRecordDecision | undefined;
  const basaltIdentity = Object.freeze({ kind: "network", provenance: "basalt-adapter", revision: 0n });
  const basaltKey = `${basaltIdentity.kind}:${basaltIdentity.provenance}:${basaltIdentity.revision}`;
  const basalt = createBrowserRequestAdapter(new Map([[basaltKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt`,
    responseBodyLimit: 1024n,
  })]]), {
    createHttpAdapter: adapterOptions => {
      const inner = new FetchHttpAdapter(adapterOptions);
      return {
        start: command => inner.start(command),
        observe: attempt => inner.observe(attempt),
        cancel: command => inner.cancel(command),
        release: (state, attempt) => {
          basaltReleaseCount += 1;
          basaltReleaseDecision = inner.release(state, attempt);
          return basaltReleaseDecision;
        },
      };
    },
  });
  let receiveBasalt: ((observed: AdapterResult<AdapterSignal<void>, AdapterFailure>) => void) | undefined;
  const basaltCompletion = new Promise<AdapterResult<AdapterSignal<void>, AdapterFailure>>(resolve => {
    receiveBasalt = resolve;
  });
  const basaltStarted = basalt.issue({
    tag: "startCommand",
    identity: basaltIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, observed => receiveBasalt?.(observed));
  if (basaltStarted.tag !== "appliedSignal") throw new Error("Basalt adapter start failed");
  assert.equal(basaltStarted.tag, "appliedSignal");
  assert.equal(basaltStarted.signal.tag, "started");
  const basaltTerminal = await basaltCompletion;
  if (basaltTerminal.tag !== "appliedSignal") throw new Error("Basalt adapter completion failed");
  assert.equal(basaltTerminal.tag, "appliedSignal");
  assert.equal(basaltTerminal.signal.tag, "completed");
  assert.equal(peerCounts.basalt, 1);
  assert.equal(basaltReleaseCount, 1);
  assert.equal(basaltReleaseDecision?.kind, "dematerialize");

  const basaltRoundtripIdentity = Object.freeze({ kind: "network", provenance: "basalt-roundtrip", revision: 0n });
  const basaltRoundtripKey = `${basaltRoundtripIdentity.kind}:${basaltRoundtripIdentity.provenance}:${basaltRoundtripIdentity.revision}`;
  const roundtripPayload = "basalt-uint8array-roundtrip";
  const basaltRoundtrip = createBrowserRequestAdapter(new Map([[basaltRoundtripKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-roundtrip`,
    init: {
      method: "POST",
      headers: { "x-basalt-trace": "trace-roundtrip" },
      body: roundtripPayload,
    },
    responseBodyLimit: 1024n,
  })]]));
  let receiveRoundtrip: ((observed: AdapterResult<AdapterSignal<void>, AdapterFailure>) => void) | undefined;
  const roundtripCompletion = new Promise<AdapterResult<AdapterSignal<void>, AdapterFailure>>(resolve => {
    receiveRoundtrip = resolve;
  });
  const roundtripStarted = basaltRoundtrip.issue({
    tag: "startCommand",
    identity: basaltRoundtripIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, observed => receiveRoundtrip?.(observed));
  if (roundtripStarted.tag !== "appliedSignal") throw new Error("Basalt roundtrip start failed");
  const roundtripTerminal = await roundtripCompletion;
  assert.equal(roundtripTerminal.tag, "appliedSignal");
  assert.equal(peerCounts.basaltRoundtrip, 1);
  assert.equal(observedRoundtripHeader, "trace-roundtrip");
  assert.deepEqual(observedRoundtripBody, new TextEncoder().encode(roundtripPayload));

  const basaltBytesIdentity = Object.freeze({ kind: "network", provenance: "basalt-roundtrip-bytes", revision: 0n });
  const basaltBytesKey = `${basaltBytesIdentity.kind}:${basaltBytesIdentity.provenance}:${basaltBytesIdentity.revision}`;
  const bytesSource = new Uint8Array([0, 1, 2, 127, 128, 255]);
  const bytesView = bytesSource.subarray(1, 5);
  const basaltBytes = createBrowserRequestAdapter(new Map([[basaltBytesKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-roundtrip`,
    init: {
      method: "POST",
      headers: { "x-basalt-trace": "trace-bytes" },
      body: bytesView,
    },
    responseBodyLimit: 1024n,
  })]]));
  let receiveBytes: ((observed: AdapterResult<AdapterSignal<void>, AdapterFailure>) => void) | undefined;
  const bytesCompletion = new Promise<AdapterResult<AdapterSignal<void>, AdapterFailure>>(resolve => {
    receiveBytes = resolve;
  });
  const bytesStarted = basaltBytes.issue({
    tag: "startCommand",
    identity: basaltBytesIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, observed => receiveBytes?.(observed));
  if (bytesStarted.tag !== "appliedSignal") throw new Error("Basalt bytes roundtrip start failed");
  const bytesTerminal = await bytesCompletion;
  assert.equal(bytesTerminal.tag, "appliedSignal");
  assert.equal(peerCounts.basaltRoundtrip, 2);
  assert.equal(observedRoundtripHeader, "trace-bytes");
  assert.deepEqual(observedRoundtripBody, new Uint8Array([1, 2, 127, 128]));

  const basaltParamsIdentity = Object.freeze({ kind: "network", provenance: "basalt-roundtrip-params", revision: 0n });
  const basaltParamsKey = `${basaltParamsIdentity.kind}:${basaltParamsIdentity.provenance}:${basaltParamsIdentity.revision}`;
  const paramsBody = new URLSearchParams({ alpha: "1", beta: "two" });
  const basaltParams = createBrowserRequestAdapter(new Map([[basaltParamsKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-roundtrip`,
    init: {
      method: "POST",
      headers: { "x-basalt-trace": "trace-params" },
      body: paramsBody,
    },
    responseBodyLimit: 1024n,
  })]]));
  let receiveParams: ((observed: AdapterResult<AdapterSignal<void>, AdapterFailure>) => void) | undefined;
  const paramsCompletion = new Promise<AdapterResult<AdapterSignal<void>, AdapterFailure>>(resolve => {
    receiveParams = resolve;
  });
  const paramsStarted = basaltParams.issue({
    tag: "startCommand",
    identity: basaltParamsIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, observed => receiveParams?.(observed));
  if (paramsStarted.tag !== "appliedSignal") throw new Error("Basalt params roundtrip start failed");
  const paramsTerminal = await paramsCompletion;
  assert.equal(paramsTerminal.tag, "appliedSignal");
  assert.equal(peerCounts.basaltRoundtrip, 3);
  assert.equal(observedRoundtripHeader, "trace-params");
  assert.deepEqual(observedRoundtripBody, new TextEncoder().encode(paramsBody.toString()));

  const basaltDefaultLimitIdentity = Object.freeze({ kind: "network", provenance: "basalt-default-limit", revision: 0n });
  const basaltDefaultLimitKey = `${basaltDefaultLimitIdentity.kind}:${basaltDefaultLimitIdentity.provenance}:${basaltDefaultLimitIdentity.revision}`;
  const basaltDefaultLimit = createBrowserRequestAdapter(new Map([[basaltDefaultLimitKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-default-limit`,
  })]]));
  let receiveBasaltDefaultLimit: ((observed: AdapterResult<AdapterSignal<void>, AdapterFailure>) => void) | undefined;
  const basaltDefaultLimitCompletion = new Promise<AdapterResult<AdapterSignal<void>, AdapterFailure>>(resolve => {
    receiveBasaltDefaultLimit = resolve;
  });
  const basaltDefaultLimitStarted = basaltDefaultLimit.issue({
    tag: "startCommand",
    identity: basaltDefaultLimitIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, observed => receiveBasaltDefaultLimit?.(observed));
  if (basaltDefaultLimitStarted.tag !== "appliedSignal") throw new Error("Basalt default-limit start failed");
  assert.equal(basaltDefaultLimitStarted.tag, "appliedSignal");
  assert.equal(basaltDefaultLimitStarted.signal.tag, "started");
  const basaltDefaultLimitTerminal = await basaltDefaultLimitCompletion;
  if (basaltDefaultLimitTerminal.tag !== "appliedSignal") throw new Error("Basalt default-limit completion failed");
  assert.equal(basaltDefaultLimitTerminal.tag, "appliedSignal");
  assert.equal(basaltDefaultLimitTerminal.signal.tag, "completed");
  assert.equal(peerCounts.basaltDefaultLimit, 1);

  const basaltNonFiniteIdentity = Object.freeze({ kind: "network", provenance: "basalt-non-finite-body", revision: 0n });
  const basaltNonFiniteKey = `${basaltNonFiniteIdentity.kind}:${basaltNonFiniteIdentity.provenance}:${basaltNonFiniteIdentity.revision}`;
  const basaltNonFinite = createBrowserRequestAdapter(new Map([[basaltNonFiniteKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-non-finite-body`,
    init: { method: "POST", body: new Blob(["non-finite body"]) },
    responseBodyLimit: 1024n,
  })]]));
  const basaltNonFiniteResult = basaltNonFinite.issue({
    tag: "startCommand",
    identity: basaltNonFiniteIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, () => { throw new Error("Basalt non-finite-body request must not reach completion"); });
  if (basaltNonFiniteResult.tag !== "adapterFailed") throw new Error("Basalt non-finite-body request must fail synchronously");
  assert.equal(basaltNonFiniteResult.tag, "adapterFailed");
  assert.equal(basaltNonFiniteResult.failure.tag, "startAdapterFailure");
  assert.equal(peerCounts.basaltNonFiniteBody, 0);

  let cancelReleaseCount = 0;
  let cancelReleaseDecision: networkEffect.HostRecordDecision | undefined;
  const basaltCancelIdentity = Object.freeze({ kind: "network", provenance: "basalt-cancel", revision: 0n });
  const basaltCancelKey = `${basaltCancelIdentity.kind}:${basaltCancelIdentity.provenance}:${basaltCancelIdentity.revision}`;
  const basaltCancel = createBrowserRequestAdapter(new Map([[basaltCancelKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-cancel`,
    responseBodyLimit: 1024n,
  })]]), {
    createHttpAdapter: adapterOptions => {
      const inner = new FetchHttpAdapter(adapterOptions);
      return {
        start: command => inner.start(command),
        observe: attempt => inner.observe(attempt),
        cancel: command => inner.cancel(command),
        release: (state, attempt) => {
          cancelReleaseCount += 1;
          cancelReleaseDecision = inner.release(state, attempt);
          return cancelReleaseDecision;
        },
      };
    },
  });
  const cancelStarted = basaltCancel.issue({
    tag: "startCommand",
    identity: basaltCancelIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, () => { throw new Error("Cancelled request must not emit completion"); });
  if (cancelStarted.tag !== "appliedSignal" || cancelStarted.signal.tag !== "started") throw new Error("Basalt cancel start failed");
  const cancelled = basaltCancel.cancel({
    tag: "cancelCommand",
    identity: basaltCancelIdentity,
    handle: cancelStarted.signal.handle,
  });
  assert.equal(cancelled.tag, "appliedSignal");
  if (cancelled.tag === "appliedSignal") assert.equal(cancelled.signal.tag, "cancelledAtAdapter");
  assert.equal(cancelReleaseCount, 1);
  assert.equal(cancelReleaseDecision?.kind, "retain");
  if (cancelReleaseDecision?.kind === "retain") {
    assert.equal(cancelReleaseDecision.reasons.length, 1);
    assert.equal(cancelReleaseDecision.reasons[0].kind, "outstandingEffect");
  }
  const cancelledAgain = basaltCancel.cancel({
    tag: "cancelCommand",
    identity: basaltCancelIdentity,
    handle: cancelStarted.signal.handle,
  });
  assert.equal(cancelledAgain.tag, "adapterFailed");

  let observeUnknownReleaseCount = 0;
  const observeUnknownIdentity = Object.freeze({ kind: "network", provenance: "basalt-observe-unknown", revision: 0n });
  const observeUnknownKey = `${observeUnknownIdentity.kind}:${observeUnknownIdentity.provenance}:${observeUnknownIdentity.revision}`;
  const observeUnknownAdapter = createBrowserRequestAdapter(new Map([[observeUnknownKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-cancel`,
    responseBodyLimit: 1024n,
  })]]), {
    createHttpAdapter: adapterOptions => {
      const inner = new FetchHttpAdapter(adapterOptions);
      const wrapped: BrowserHttpAdapter = {
        start: command => inner.start(command),
        observe: attempt => Object.freeze({ tag: "UnknownExecution", handle: attempt.handle }),
        cancel: command => inner.cancel(command),
        release: (state, attempt) => {
          observeUnknownReleaseCount += 1;
          return inner.release(state, attempt);
        },
      };
      return wrapped;
    },
  });
  let receiveObserveUnknown: ((observed: AdapterResult<AdapterSignal<void>, AdapterFailure>) => void) | undefined;
  const observeUnknownResult = new Promise<AdapterResult<AdapterSignal<void>, AdapterFailure>>(resolve => {
    receiveObserveUnknown = resolve;
  });
  const observeUnknownStarted = observeUnknownAdapter.issue({
    tag: "startCommand",
    identity: observeUnknownIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, observed => receiveObserveUnknown?.(observed));
  assert.equal(observeUnknownStarted.tag, "appliedSignal");
  const observeUnknownOutcome = await observeUnknownResult;
  assert.equal(observeUnknownOutcome.tag, "adapterFailed");
  if (observeUnknownOutcome.tag === "adapterFailed") {
    assert.equal(observeUnknownOutcome.failure.tag, "completionAdapterFailure");
    assert.ok(observeUnknownOutcome.failure.detail.includes("UnknownExecution:"));
  }
  assert.equal(observeUnknownReleaseCount, 0);

  let cancelUnknownReleaseCount = 0;
  const cancelUnknownIdentity = Object.freeze({ kind: "network", provenance: "basalt-cancel-unknown", revision: 0n });
  const cancelUnknownKey = `${cancelUnknownIdentity.kind}:${cancelUnknownIdentity.provenance}:${cancelUnknownIdentity.revision}`;
  const cancelUnknownAdapter = createBrowserRequestAdapter(new Map([[cancelUnknownKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-cancel`,
    responseBodyLimit: 1024n,
  })]]), {
    createHttpAdapter: adapterOptions => {
      const inner = new FetchHttpAdapter(adapterOptions);
      return {
        start: command => inner.start(command),
        observe: attempt => inner.observe(attempt),
        cancel: command => Object.freeze({ tag: "UnknownExecution", handle: command.handle }),
        release: (state, attempt) => {
          cancelUnknownReleaseCount += 1;
          return inner.release(state, attempt);
        },
      };
    },
  });
  const cancelUnknownStarted = cancelUnknownAdapter.issue({
    tag: "startCommand",
    identity: cancelUnknownIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, () => {});
  if (cancelUnknownStarted.tag !== "appliedSignal" || cancelUnknownStarted.signal.tag !== "started") throw new Error("cancel-unknown start failed");
  const cancelUnknownOutcome = cancelUnknownAdapter.cancel({
    tag: "cancelCommand",
    identity: cancelUnknownIdentity,
    handle: cancelUnknownStarted.signal.handle,
  });
  assert.equal(cancelUnknownOutcome.tag, "adapterFailed");
  if (cancelUnknownOutcome.tag === "adapterFailed") {
    assert.equal(cancelUnknownOutcome.failure.tag, "cancellationAdapterFailure");
    assert.ok(cancelUnknownOutcome.failure.detail.includes("UnknownExecution:"));
  }
  assert.equal(cancelUnknownReleaseCount, 0);

  let cancelPendingReleaseCount = 0;
  const cancelPendingIdentity = Object.freeze({ kind: "network", provenance: "basalt-cancel-pending", revision: 0n });
  const cancelPendingKey = `${cancelPendingIdentity.kind}:${cancelPendingIdentity.provenance}:${cancelPendingIdentity.revision}`;
  const cancelPendingAdapter = createBrowserRequestAdapter(new Map([[cancelPendingKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-cancel`,
    responseBodyLimit: 1024n,
  })]]), {
    createHttpAdapter: adapterOptions => {
      const inner = new FetchHttpAdapter(adapterOptions);
      return {
        start: command => inner.start(command),
        observe: attempt => inner.observe(attempt),
        cancel: command => Object.freeze({ tag: "Pending", attempt: command.attempt, handle: command.handle }),
        release: (state, attempt) => {
          cancelPendingReleaseCount += 1;
          return inner.release(state, attempt);
        },
      };
    },
  });
  const cancelPendingStarted = cancelPendingAdapter.issue({
    tag: "startCommand",
    identity: cancelPendingIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, () => {});
  if (cancelPendingStarted.tag !== "appliedSignal" || cancelPendingStarted.signal.tag !== "started") throw new Error("cancel-pending start failed");
  const cancelPendingOutcome = cancelPendingAdapter.cancel({
    tag: "cancelCommand",
    identity: cancelPendingIdentity,
    handle: cancelPendingStarted.signal.handle,
  });
  assert.equal(cancelPendingOutcome.tag, "adapterFailed");
  if (cancelPendingOutcome.tag === "adapterFailed") {
    assert.equal(cancelPendingOutcome.failure.tag, "cancellationAdapterFailure");
    assert.equal(cancelPendingOutcome.failure.detail, "Pending");
  }
  assert.equal(cancelPendingReleaseCount, 0);

  let cancelResponseReleaseCount = 0;
  const cancelResponseIdentity = Object.freeze({ kind: "network", provenance: "basalt-cancel-response", revision: 0n });
  const cancelResponseKey = `${cancelResponseIdentity.kind}:${cancelResponseIdentity.provenance}:${cancelResponseIdentity.revision}`;
  const cancelResponseAdapter = createBrowserRequestAdapter(new Map([[cancelResponseKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-cancel`,
    responseBodyLimit: 1024n,
  })]]), {
    createHttpAdapter: adapterOptions => {
      const inner = new FetchHttpAdapter(adapterOptions);
      return {
        start: command => inner.start(command),
        observe: attempt => inner.observe(attempt),
        cancel: command => Object.freeze({
          tag: "Delivered",
          delivery: 0n,
          observation: Object.freeze({
            tag: "ResponseObservation",
            attempt: command.attempt,
            handle: command.handle,
            sourceSequence: networkEffect.sourceSome(0n),
            response: Object.freeze({ status: 200, headers: Object.freeze([]), body: new Uint8Array(0) }),
            provenance: "LibraryNormalized",
            effect: Object.freeze({ tag: "Unknown", reason: "ProtocolWitnessMissing" }),
          }),
        }),
        release: (state, attempt) => {
          cancelResponseReleaseCount += 1;
          return inner.release(state, attempt);
        },
      };
    },
  });
  const cancelResponseStarted = cancelResponseAdapter.issue({
    tag: "startCommand",
    identity: cancelResponseIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, () => {});
  if (cancelResponseStarted.tag !== "appliedSignal" || cancelResponseStarted.signal.tag !== "started") throw new Error("cancel-response start failed");
  const cancelResponseOutcome = cancelResponseAdapter.cancel({
    tag: "cancelCommand",
    identity: cancelResponseIdentity,
    handle: cancelResponseStarted.signal.handle,
  });
  assert.equal(cancelResponseOutcome.tag, "adapterFailed");
  if (cancelResponseOutcome.tag === "adapterFailed") {
    assert.equal(cancelResponseOutcome.failure.tag, "cancellationAdapterFailure");
    assert.equal(cancelResponseOutcome.failure.detail, "Response");
  }
  assert.equal(cancelResponseReleaseCount, 1);

  const observeReleaseRejectedIdentity = Object.freeze({ kind: "network", provenance: "basalt-observe-release-rejected", revision: 0n });
  const observeReleaseRejectedKey = `${observeReleaseRejectedIdentity.kind}:${observeReleaseRejectedIdentity.provenance}:${observeReleaseRejectedIdentity.revision}`;
  const observeReleaseRejectedAdapter = createBrowserRequestAdapter(new Map([[observeReleaseRejectedKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-release-rejected`,
    responseBodyLimit: 1024n,
  })]]), {
    createHttpAdapter: adapterOptions => {
      const inner = new FetchHttpAdapter(adapterOptions);
      return {
        start: command => inner.start(command),
        observe: attempt => inner.observe(attempt),
        cancel: command => inner.cancel(command),
        release: (state, attempt) => {
          inner.release(state, attempt);
          return Object.freeze({ kind: "rejected", missing: "recoverabilityUnknown" });
        },
      };
    },
  });
  let receiveObserveReleaseRejected: ((observed: AdapterResult<AdapterSignal<void>, AdapterFailure>) => void) | undefined;
  const observeReleaseRejectedDone = new Promise<AdapterResult<AdapterSignal<void>, AdapterFailure>>(resolve => {
    receiveObserveReleaseRejected = resolve;
  });
  const observeReleaseRejectedStart = observeReleaseRejectedAdapter.issue({
    tag: "startCommand",
    identity: observeReleaseRejectedIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, observed => receiveObserveReleaseRejected?.(observed));
  assert.equal(observeReleaseRejectedStart.tag, "appliedSignal");
  const observeReleaseRejectedOutcome = await observeReleaseRejectedDone;
  assert.equal(observeReleaseRejectedOutcome.tag, "adapterFailed");
  if (observeReleaseRejectedOutcome.tag === "adapterFailed") {
    assert.equal(observeReleaseRejectedOutcome.failure.tag, "completionAdapterFailure");
    assert.equal(observeReleaseRejectedOutcome.failure.detail, "HostRecordReleaseRejected:recoverabilityUnknown");
  }

  const observeReleaseRetainedIdentity = Object.freeze({ kind: "network", provenance: "basalt-observe-release-retained", revision: 0n });
  const observeReleaseRetainedKey = `${observeReleaseRetainedIdentity.kind}:${observeReleaseRetainedIdentity.provenance}:${observeReleaseRetainedIdentity.revision}`;
  const observeReleaseRetainedAdapter = createBrowserRequestAdapter(new Map([[observeReleaseRetainedKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-release-retained`,
    responseBodyLimit: 1024n,
  })]]), {
    createHttpAdapter: adapterOptions => {
      const inner = new FetchHttpAdapter(adapterOptions);
      return {
        start: command => inner.start(command),
        observe: attempt => inner.observe(attempt),
        cancel: command => inner.cancel(command),
        release: (state, attempt) => {
          inner.release(state, attempt);
          return Object.freeze({
            kind: "retain" as const,
            reasons: Object.freeze([{ kind: "futureUse" as const, target: attempt.prepared.input.attempt }]),
          });
        },
      };
    },
  });
  let receiveObserveReleaseRetained: ((observed: AdapterResult<AdapterSignal<void>, AdapterFailure>) => void) | undefined;
  const observeReleaseRetainedDone = new Promise<AdapterResult<AdapterSignal<void>, AdapterFailure>>(resolve => {
    receiveObserveReleaseRetained = resolve;
  });
  const observeReleaseRetainedStart = observeReleaseRetainedAdapter.issue({
    tag: "startCommand",
    identity: observeReleaseRetainedIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, observed => receiveObserveReleaseRetained?.(observed));
  assert.equal(observeReleaseRetainedStart.tag, "appliedSignal");
  const observeReleaseRetainedOutcome = await observeReleaseRetainedDone;
  assert.equal(observeReleaseRetainedOutcome.tag, "adapterFailed");
  if (observeReleaseRetainedOutcome.tag === "adapterFailed") {
    assert.equal(observeReleaseRetainedOutcome.failure.tag, "completionAdapterFailure");
    assert.ok(observeReleaseRetainedOutcome.failure.detail.startsWith("HostRecordRetained:futureUse:"));
  }

  const observeMismatchIdentity = Object.freeze({ kind: "network", provenance: "basalt-observe-release-mismatch", revision: 0n });
  const observeMismatchKey = `${observeMismatchIdentity.kind}:${observeMismatchIdentity.provenance}:${observeMismatchIdentity.revision}`;
  const observeMismatchAdapter = createBrowserRequestAdapter(new Map([[observeMismatchKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-release-mismatch`,
    responseBodyLimit: 1024n,
  })]]), {
    createHttpAdapter: adapterOptions => {
      const inner = new FetchHttpAdapter(adapterOptions);
      return {
        start: command => inner.start(command),
        observe: attempt => inner.observe(attempt),
        cancel: command => inner.cancel(command),
        release: (state, attempt) => {
          inner.release(state, attempt);
          return Object.freeze({
            kind: "retain" as const,
            reasons: Object.freeze([{
              kind: "outstandingEffect" as const,
              target: Object.freeze({ logical: attempt.prepared.input.attempt.logical, ordinal: 99n }),
            }]),
          });
        },
      };
    },
  });
  let receiveObserveMismatch: ((observed: AdapterResult<AdapterSignal<void>, AdapterFailure>) => void) | undefined;
  const observeMismatchDone = new Promise<AdapterResult<AdapterSignal<void>, AdapterFailure>>(resolve => {
    receiveObserveMismatch = resolve;
  });
  const observeMismatchStart = observeMismatchAdapter.issue({
    tag: "startCommand",
    identity: observeMismatchIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, observed => receiveObserveMismatch?.(observed));
  assert.equal(observeMismatchStart.tag, "appliedSignal");
  const observeMismatchOutcome = await observeMismatchDone;
  assert.equal(observeMismatchOutcome.tag, "adapterFailed");
  if (observeMismatchOutcome.tag === "adapterFailed") {
    assert.equal(observeMismatchOutcome.failure.tag, "completionAdapterFailure");
    assert.ok(observeMismatchOutcome.failure.detail.includes("HostRecordRetained:outstandingEffect:"));
    assert.ok(observeMismatchOutcome.failure.detail.endsWith("#99"));
  }

  const observeFailedReleaseIdentity = Object.freeze({ kind: "network", provenance: "basalt-observe-failed-release", revision: 0n });
  const observeFailedReleaseKey = `${observeFailedReleaseIdentity.kind}:${observeFailedReleaseIdentity.provenance}:${observeFailedReleaseIdentity.revision}`;
  const observeFailedReleaseAdapter = createBrowserRequestAdapter(new Map([[observeFailedReleaseKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-cancel`,
    responseBodyLimit: 1024n,
  })]]), {
    createHttpAdapter: adapterOptions => {
      const inner = new FetchHttpAdapter(adapterOptions);
      return {
        start: command => inner.start(command),
        observe: attempt => Object.freeze({
          tag: "Delivered",
          delivery: 0n,
          observation: Object.freeze({
            tag: "FailureObservation",
            attempt: attempt.prepared.input.attempt,
            handle: attempt.handle,
            sourceSequence: networkEffect.sourceNone(),
            failure: Object.freeze({
              attempt: attempt.prepared.input.attempt,
              stage: "ResponseHeaders" as const,
              configuration: attempt.prepared.input.configuration,
              cause: Object.freeze({ tag: "HostRuntimeFailure" as const }),
            }),
            effect: Object.freeze({ tag: "Unknown", reason: "ProtocolWitnessMissing" }),
          }),
        }),
        cancel: command => inner.cancel(command),
        release: (state, attempt) => {
          inner.release(state, attempt);
          return Object.freeze({ kind: "rejected", missing: "removedObservationsUndeclared" });
        },
      };
    },
  });
  let receiveObserveFailedRelease: ((observed: AdapterResult<AdapterSignal<void>, AdapterFailure>) => void) | undefined;
  const observeFailedReleaseDone = new Promise<AdapterResult<AdapterSignal<void>, AdapterFailure>>(resolve => {
    receiveObserveFailedRelease = resolve;
  });
  const observeFailedReleaseStart = observeFailedReleaseAdapter.issue({
    tag: "startCommand",
    identity: observeFailedReleaseIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, observed => receiveObserveFailedRelease?.(observed));
  assert.equal(observeFailedReleaseStart.tag, "appliedSignal");
  const observeFailedReleaseOutcome = await observeFailedReleaseDone;
  assert.equal(observeFailedReleaseOutcome.tag, "adapterFailed");
  if (observeFailedReleaseOutcome.tag === "adapterFailed") {
    assert.equal(observeFailedReleaseOutcome.failure.tag, "completionAdapterFailure");
    assert.equal(observeFailedReleaseOutcome.failure.detail, "ResponseHeaders:HostRuntimeFailure;HostRecordReleaseRejected:removedObservationsUndeclared");
  }

  const cancelReleaseRejectedIdentity = Object.freeze({ kind: "network", provenance: "basalt-cancel-release-rejected", revision: 0n });
  const cancelReleaseRejectedKey = `${cancelReleaseRejectedIdentity.kind}:${cancelReleaseRejectedIdentity.provenance}:${cancelReleaseRejectedIdentity.revision}`;
  const cancelReleaseRejectedAdapter = createBrowserRequestAdapter(new Map([[cancelReleaseRejectedKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-cancel`,
    responseBodyLimit: 1024n,
  })]]), {
    createHttpAdapter: adapterOptions => {
      const inner = new FetchHttpAdapter(adapterOptions);
      return {
        start: command => inner.start(command),
        observe: attempt => inner.observe(attempt),
        cancel: command => inner.cancel(command),
        release: (state, attempt) => {
          inner.release(state, attempt);
          return Object.freeze({ kind: "rejected", missing: "removedObservationsUndeclared" });
        },
      };
    },
  });
  const cancelReleaseRejectedStart = cancelReleaseRejectedAdapter.issue({
    tag: "startCommand",
    identity: cancelReleaseRejectedIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, () => {});
  if (cancelReleaseRejectedStart.tag !== "appliedSignal" || cancelReleaseRejectedStart.signal.tag !== "started") throw new Error("cancel-release-rejected start failed");
  const cancelReleaseRejectedOutcome = cancelReleaseRejectedAdapter.cancel({
    tag: "cancelCommand",
    identity: cancelReleaseRejectedIdentity,
    handle: cancelReleaseRejectedStart.signal.handle,
  });
  assert.equal(cancelReleaseRejectedOutcome.tag, "adapterFailed");
  if (cancelReleaseRejectedOutcome.tag === "adapterFailed") {
    assert.equal(cancelReleaseRejectedOutcome.failure.tag, "cancellationAdapterFailure");
    assert.equal(cancelReleaseRejectedOutcome.failure.detail, "HostRecordReleaseRejected:removedObservationsUndeclared");
  }

  const cancelReleaseRetainedIdentity = Object.freeze({ kind: "network", provenance: "basalt-cancel-release-retained", revision: 0n });
  const cancelReleaseRetainedKey = `${cancelReleaseRetainedIdentity.kind}:${cancelReleaseRetainedIdentity.provenance}:${cancelReleaseRetainedIdentity.revision}`;
  const cancelReleaseRetainedAdapter = createBrowserRequestAdapter(new Map([[cancelReleaseRetainedKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-cancel`,
    responseBodyLimit: 1024n,
  })]]), {
    createHttpAdapter: adapterOptions => {
      const inner = new FetchHttpAdapter(adapterOptions);
      return {
        start: command => inner.start(command),
        observe: attempt => inner.observe(attempt),
        cancel: command => inner.cancel(command),
        release: (state, attempt) => {
          inner.release(state, attempt);
          return Object.freeze({
            kind: "retain" as const,
            reasons: Object.freeze([{ kind: "observationNotPreserved" as const, observation: "Undelivered" as const }]),
          });
        },
      };
    },
  });
  const cancelReleaseRetainedStart = cancelReleaseRetainedAdapter.issue({
    tag: "startCommand",
    identity: cancelReleaseRetainedIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, () => {});
  if (cancelReleaseRetainedStart.tag !== "appliedSignal" || cancelReleaseRetainedStart.signal.tag !== "started") throw new Error("cancel-release-retained start failed");
  const cancelReleaseRetainedOutcome = cancelReleaseRetainedAdapter.cancel({
    tag: "cancelCommand",
    identity: cancelReleaseRetainedIdentity,
    handle: cancelReleaseRetainedStart.signal.handle,
  });
  assert.equal(cancelReleaseRetainedOutcome.tag, "adapterFailed");
  if (cancelReleaseRetainedOutcome.tag === "adapterFailed") {
    assert.equal(cancelReleaseRetainedOutcome.failure.tag, "cancellationAdapterFailure");
    assert.equal(cancelReleaseRetainedOutcome.failure.detail, "HostRecordRetained:observationNotPreserved:Undelivered");
  }

  const cancelResponseRejectedIdentity = Object.freeze({ kind: "network", provenance: "basalt-cancel-response-rejected", revision: 0n });
  const cancelResponseRejectedKey = `${cancelResponseRejectedIdentity.kind}:${cancelResponseRejectedIdentity.provenance}:${cancelResponseRejectedIdentity.revision}`;
  const cancelResponseRejectedAdapter = createBrowserRequestAdapter(new Map([[cancelResponseRejectedKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt-cancel`,
    responseBodyLimit: 1024n,
  })]]), {
    createHttpAdapter: adapterOptions => {
      const inner = new FetchHttpAdapter(adapterOptions);
      return {
        start: command => inner.start(command),
        observe: attempt => inner.observe(attempt),
        cancel: command => Object.freeze({
          tag: "Delivered",
          delivery: 0n,
          observation: Object.freeze({
            tag: "ResponseObservation",
            attempt: command.attempt,
            handle: command.handle,
            sourceSequence: networkEffect.sourceSome(0n),
            response: Object.freeze({ status: 200, headers: Object.freeze([]), body: new Uint8Array(0) }),
            provenance: "LibraryNormalized",
            effect: Object.freeze({ tag: "Unknown", reason: "ProtocolWitnessMissing" }),
          }),
        }),
        release: (state, attempt) => {
          inner.release(state, attempt);
          return Object.freeze({ kind: "rejected", missing: "recoverabilityUnknown" });
        },
      };
    },
  });
  const cancelResponseRejectedStart = cancelResponseRejectedAdapter.issue({
    tag: "startCommand",
    identity: cancelResponseRejectedIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, () => {});
  if (cancelResponseRejectedStart.tag !== "appliedSignal" || cancelResponseRejectedStart.signal.tag !== "started") throw new Error("cancel-response-rejected start failed");
  const cancelResponseRejectedOutcome = cancelResponseRejectedAdapter.cancel({
    tag: "cancelCommand",
    identity: cancelResponseRejectedIdentity,
    handle: cancelResponseRejectedStart.signal.handle,
  });
  assert.equal(cancelResponseRejectedOutcome.tag, "adapterFailed");
  if (cancelResponseRejectedOutcome.tag === "adapterFailed") {
    assert.equal(cancelResponseRejectedOutcome.failure.tag, "cancellationAdapterFailure");
    assert.equal(cancelResponseRejectedOutcome.failure.detail, "Response;HostRecordReleaseRejected:recoverabilityUnknown");
  }

  const colonIdentity = Object.freeze({ kind: "net:http", provenance: "tenant:42:fetch", revision: 7n });
  const colonKey = `${colonIdentity.kind}:${colonIdentity.provenance}:${colonIdentity.revision}`;
  const colonAdapter = createBrowserRequestAdapter(new Map([[colonKey, Object.freeze({
    tag: "Fetch" as const,
    url: `http://127.0.0.1:${address.port}/basalt`,
    responseBodyLimit: 1024n,
  })]]));
  let receiveColon: ((observed: AdapterResult<AdapterSignal<void>, AdapterFailure>) => void) | undefined;
  const colonCompletion = new Promise<AdapterResult<AdapterSignal<void>, AdapterFailure>>(resolve => {
    receiveColon = resolve;
  });
  const colonStarted = colonAdapter.issue({
    tag: "startCommand",
    identity: colonIdentity,
    footprint: { reads: [], writes: [], effectClass: "Pure" },
  }, observed => receiveColon?.(observed));
  assert.equal(colonStarted.tag, "appliedSignal");
  const colonTerminal = await colonCompletion;
  assert.equal(colonTerminal.tag, "appliedSignal");
  if (colonTerminal.tag === "appliedSignal") {
    assert.equal(colonTerminal.signal.tag, "completed");
    assert.deepEqual(colonTerminal.signal.identity, colonIdentity);
  }
  if (colonStarted.tag === "appliedSignal" && colonStarted.signal.tag === "started") {
    const staleColonCancel = colonAdapter.cancel({
      tag: "cancelCommand",
      identity: colonIdentity,
      handle: colonStarted.signal.handle,
    });
    assert.equal(staleColonCancel.tag, "adapterFailed");
    if (staleColonCancel.tag === "adapterFailed") {
      assert.deepEqual(staleColonCancel.failure.identity, colonIdentity);
    }
  }

  const instructionDigest = createHash("sha256").update(JSON.stringify({
    method: instruction.method,
    target: instruction.target,
    headers: instruction.headers,
    bodyLength: instruction.body.length,
  })).digest("hex");
  console.log(JSON.stringify({
    result: "accepted",
    terminal: terminal.settled.terminal,
    networkAttemptCount,
    issuedCommandCount,
    peerReceivedCount,
    peerReceivedWithinIssued: peerReceivedCount <= issuedCommandCount,
    causalIdentity: {
      attempt: identity,
      ordinal: "0",
      instructionDigest,
      handle: hostStart.handle.value,
    },
    basalt: {
      terminal: basaltTerminal.signal.tag,
      peerReceivedCount: peerCounts.basalt,
      releaseCount: basaltReleaseCount,
      cancelReleaseCount,
    },
  }, (_key, value) => typeof value === "bigint" ? value.toString() : value));
} finally {
  for (const pending of pendingCancelResponses) pending.destroy();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

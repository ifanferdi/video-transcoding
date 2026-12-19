import { afterEach, describe, expect, mock, test } from "bun:test";

let state;
let effectCleanup;
let client;
let latestSource;
let tick;
const originalSetInterval = globalThis.setInterval;
const originalClearInterval = globalThis.clearInterval;
globalThis.setInterval = (callback) => {
  tick = callback;
  return 1;
};
globalThis.clearInterval = () => {};
class ControlledEventSource {
  constructor(url) {
    this.url = url;
    // The test captures the source instance to drive events.
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    latestSource = this;
  }
  open() {
    this.onopen?.();
  }
  emit(payload) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
  close() {
    this.closed = true;
  }
}
const originalEventSource = globalThis.EventSource;
globalThis.EventSource = ControlledEventSource;
mock.module("react", () => ({
  useState: (initial) => [
    (state ??= initial),
    (update) => {
      state = typeof update === "function" ? update(state) : update;
    },
  ],
  useEffect: (effect) => {
    effectCleanup = effect();
  },
}));
mock.module("@tanstack/react-query", () => ({ useQueryClient: () => client }));
const { useProgress } = await import("@/hooks/use-progress");

function useHarness() {
  state = undefined;
  const persisted = [
    { id: 1, status: "processing" },
    { id: 2, status: "processing" },
  ];
  let cached = { data: structuredClone(persisted) };
  let refreshes = 0;
  client = {
    invalidateQueries: () => {
      refreshes++;
      cached = { data: structuredClone(persisted) };
      return Promise.resolve();
    },
    setQueryData: (_key, update) => {
      cached = update(cached);
    },
  };
  useProgress(cached.data);
  return {
    persisted,
    source: latestSource,
    get cache() {
      return cached.data;
    },
    get refreshes() {
      return refreshes;
    },
  };
}
afterEach(() => {
  effectCleanup?.();
  effectCleanup = undefined;
});

describe("controlled progress events", () => {
  test("finishing 100 waits for persisted ready, without affecting the other job", () => {
    // The harness invokes the hook with controlled React primitives.
    const run = useHarness();
    run.source.open();
    run.source.emit({ id: 2, status: "processing", percent: 42 });
    run.source.emit({ id: 1, status: "finishing", percent: 100 });
    expect(run.cache.find((v) => v.id === 1).status).not.toBe("ready");
    expect(state[1]).toEqual({ stage: "finishing", percent: 100 });
    expect(state[2]).toEqual({ stage: "processing", percent: 42 });
    run.persisted[0].status = "ready";
    tick();
    expect(run.cache.find((v) => v.id === 1).status).toBe("ready");
    run.source.emit({ id: 1, status: "ready", percent: 100 });
    expect(run.cache.find((v) => v.id === 1).status).toBe("ready");
    expect(state[1]).toBeUndefined();
    expect(state[2].percent).toBe(42);
  });
  test("failure reconciles persisted status and reconnect fetches missed changes", () => {
    // The harness invokes the hook with controlled React primitives.
    const run = useHarness();
    run.source.open();
    run.persisted[0].status = "failed";
    run.source.emit({ id: 1, status: "failed", percent: 34 });
    expect(run.cache[0].status).toBe("failed");
    expect(run.cache[1].status).toBe("processing");
    run.persisted[1].status = "ready";
    const before = run.refreshes;
    run.source.open(); // EventSource fires open again after reconnect.
    expect(run.refreshes).toBe(before + 1);
    expect(run.cache[1].status).toBe("ready");
  });
});
process.on("exit", () => {
  globalThis.EventSource = originalEventSource;
  globalThis.setInterval = originalSetInterval;
  globalThis.clearInterval = originalClearInterval;
});

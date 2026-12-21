import { afterEach, describe, expect, mock, test } from "bun:test";

let state;
let effectCleanup;
let client;
let latestSource;
let tick;
let eventRef;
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
  useRef: (initial) => (eventRef ??= { current: initial }),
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
  eventRef = undefined;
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
    getQueryData: () => cached,
    setQueryData: (_key, update) => {
      cached = update(cached);
    },
  };
  useProgress(cached.data);
  return {
    persisted,
    source: latestSource,
    reconnect() {
      effectCleanup?.();
      useProgress(cached.data);
      return latestSource;
    },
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
  test("ignores stale and duplicate ordered events before applying any side effects", () => {
    const run = useHarness();
    const event = { id: 1, dispatchId: 3, revision: 2, attempt: 1, sequence: 10, updatedAt: "2026-01-02T00:00:00Z" };
    run.source.emit({ ...event, status: "finishing", percent: 60 });
    const refreshes = run.refreshes;

    run.source.emit({ ...event, status: "ready", percent: 100 });
    run.source.emit({ ...event, sequence: 9, status: "failed", percent: 0, isThumbnailReady: true });
    run.source.emit({ ...event, revision: 1, sequence: 99, status: "processing", percent: 10 });
    run.source.emit({ ...event, dispatchId: 2, revision: 99, sequence: 99, status: "ready", percent: 100 });
    expect(state[1]).toEqual({ stage: "finishing", percent: 60 });
    expect(run.cache[0].status).toBe("finishing");
    expect(run.refreshes).toBe(refreshes);

    run.source.emit({ ...event, id: 2, sequence: 1, status: "processing", percent: 20 });
    run.source.emit({ ...event, attempt: 2, sequence: 1, status: "processing", percent: 5 });
    run.source.emit({ ...event, sequence: 100, status: "ready", percent: 100 });
    expect(state[1]).toEqual({ stage: "processing", percent: 5 });
    expect(state[2]).toEqual({ stage: "processing", percent: 20 });

    run.source.emit({ ...event, revision: 3, attempt: 0, sequence: 1, status: "ready", percent: 100 });
    expect(state[1]).toBeUndefined();
    run.source.emit({ ...event, attempt: 9, sequence: 100, status: "finishing", percent: 90 });
    expect(state[1]).toBeUndefined();

    run.source.emit({ ...event, dispatchId: 4, revision: 1, attempt: 0, sequence: 1, status: "processing", percent: 1 });
    expect(state[1]).toEqual({ stage: "processing", percent: 1 });
  });

  test("keeps ordered watermarks across reconnects and orders attempt-less events", () => {
    const run = useHarness();
    const event = { id: 1, dispatchId: 1, revision: 1, sequence: 3, updatedAt: "2026-01-02T00:00:00Z" };
    run.source.emit({ ...event, status: "processing", percent: 30 });
    const source = run.reconnect();
    source.emit({ ...event, sequence: 2, status: "ready", percent: 100 });
    expect(state[1]).toEqual({ stage: "processing", percent: 30 });
    source.emit({ ...event, attempt: 1, sequence: 1, status: "processing", percent: 5 });
    source.emit({ ...event, sequence: 4, status: "failed", percent: 0 });
    expect(state[1]).toEqual({ stage: "processing", percent: 5 });
  });

  test("orders legacy and mixed-version events by timestamp", () => {
    const run = useHarness();
    run.source.emit({ id: 1, status: "processing", percent: 50, updatedAt: "2026-01-02T00:00:00Z" });
    run.source.emit({ id: 1, status: "processing", percent: 20, updatedAt: "2026-01-01T00:00:00Z" });
    run.source.emit({ id: 1, status: "ready", percent: 100, updatedAt: "2026-01-01T00:00:00Z" });
    expect(state[1]).toEqual({ stage: "processing", percent: 50 });
    run.source.emit({ id: 1, status: "processing", percent: 55, updatedAt: "2026-01-02T12:00:00Z" });
    expect(state[1]).toEqual({ stage: "processing", percent: 55 });

    run.source.emit({ id: 1, dispatchId: 1, revision: 1, sequence: 2, status: "processing", percent: 60, updatedAt: "2026-01-03T00:00:00Z" });
    run.source.emit({ id: 1, status: "ready", percent: 100, updatedAt: "2026-01-02T00:00:00Z" });
    expect(state[1]).toEqual({ stage: "processing", percent: 60 });
    run.source.emit({ id: 1, status: "finishing", percent: 80, updatedAt: "2026-01-04T00:00:00Z" });
    expect(state[1]).toEqual({ stage: "finishing", percent: 80 });
    run.source.emit({ id: 1, status: "ready", percent: 100, updatedAt: "2026-01-03T12:00:00Z" });
    run.source.emit({ id: 1, dispatchId: 1, revision: 1, sequence: 3, status: "ready", percent: 100, updatedAt: "2026-01-03T12:00:00Z" });
    run.source.emit({ id: 1, dispatchId: 1, revision: 1, sequence: 1, status: "ready", percent: 100, updatedAt: "2026-01-05T00:00:00Z" });
    expect(state[1]).toEqual({ stage: "finishing", percent: 80 });
    run.source.emit({ id: 1, dispatchId: 1, revision: 1, sequence: 3, status: "ready", percent: 100, updatedAt: "2026-01-05T00:00:00Z" });
    expect(state[1]).toBeUndefined();
  });

  test("does not overwrite persisted ready with a late finishing event", () => {
    const run = useHarness();
    run.persisted[0].status = "ready";
    tick();

    run.source.emit({ id: 1, status: "finishing", percent: 80, updatedAt: "2026-01-01T00:00:00Z" });
    expect(run.cache[0].status).toBe("ready");
    expect(run.cache[1].status).toBe("processing");

    run.source.emit({ id: 2, status: "finishing", percent: 80, updatedAt: "2026-01-01T00:00:00Z" });
    expect(run.cache[1].status).toBe("finishing");
  });

  test("late finishing and transient progress cannot replace persisted ready or failed jobs, but retries resume", () => {
    const run = useHarness();
    run.persisted[0].status = "ready";
    run.persisted[1].status = "failed";
    tick();

    run.source.emit({ id: 1, status: "finishing", percent: 100 });
    run.source.emit({ id: 2, status: "processing", percent: 41 });
    expect(run.cache.map((video) => video.status)).toEqual(["ready", "failed"]);
    expect(state[1]).toBeUndefined();
    expect(state[2]).toBeUndefined();

    run.persisted[1].status = "processing";
    tick();
    run.source.emit({ id: 2, status: "processing", percent: 12 });
    expect(state[2]).toEqual({ stage: "processing", percent: 12 });
  });

  test("a retry event replays after the failed cache refreshes", () => {
    const run = useHarness();
    run.persisted[0].status = "failed";
    tick();

    const retry = {
      id: 1,
      dispatchId: 4,
      revision: 1,
      attempt: 1,
      sequence: 1,
      updatedAt: "2026-01-02T00:00:00Z",
      status: "processing",
      percent: 12,
    };
    const refreshes = run.refreshes;
    run.source.emit(retry);
    expect(run.refreshes).toBe(refreshes + 1);
    expect(run.cache[0].status).toBe("failed");
    expect(state[1]).toBeUndefined();

    run.persisted[0].status = "processing";
    tick();
    run.source.emit(retry);
    expect(state[1]).toEqual({ stage: "processing", percent: 12 });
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

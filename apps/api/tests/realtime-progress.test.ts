import { beforeEach, describe, expect, mock, test } from 'bun:test';

let listener: (event: any) => void;
let readSnapshot: () => Promise<Record<string, string>>;
const unsubscribe = mock(() => {});
mock.module('@/use-cases/_base-use-case', () => ({
  default: class {
    repositories = {
      tools: {
        redisRepository: { hgetall: () => readSnapshot() },
        progressHub: {
          subscribe: async (callback: typeof listener) => {
            listener = callback;
            return unsubscribe;
          },
        },
      },
    };
  },
}));
const { default: RealtimeProgressVideo } =
  await import('../src/use-cases/video/realtime-progress-video');

const stream = (sent: string[], onClose: (callback: () => void) => void = () => {}) => ({
  send: (event: unknown) =>
    sent.push(`data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`),
  onClose,
});

describe('progress stream', () => {
  beforeEach(() => unsubscribe.mockClear());
  test('delivers changes during snapshot without replaying an older snapshot for the same video', async () => {
    const sent: string[] = [];
    const newer = { id: 1, status: 'ready', percent: 100, updatedAt: '2026-01-01' };
    readSnapshot = async () => {
      listener(newer);
      return {
        '1': JSON.stringify({ ...newer, status: 'processing' }),
        '2': JSON.stringify({ id: 2, status: 'processing' }),
      };
    };
    await new RealtimeProgressVideo(null as any).execute(stream(sent));
    expect(sent.map((s) => JSON.parse(s.slice(6)))).toEqual([
      { id: 2, status: 'processing' },
      newer,
    ]);
    listener({ id: 2, status: 'failed', percent: 0 });
    expect(JSON.parse(sent[2].slice(6)).status).toBe('failed');
  });
  test('disconnect during snapshot releases the subscriber and emits nothing', async () => {
    let close = () => {};
    let finish!: (value: Record<string, string>) => void;
    readSnapshot = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const sent: string[] = [];
    const execution = new RealtimeProgressVideo(null as any).execute(
      stream(sent, (cb) => {
        close = cb;
      }),
    );
    await Promise.resolve();
    close();
    finish({ '1': '{"id":1}' });
    await execution;
    expect(sent).toEqual([]);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
  test('unsubscribes when loading the snapshot fails', async () => {
    readSnapshot = async () => {
      throw new Error('redis unavailable');
    };
    await expect(new RealtimeProgressVideo(null as any).execute(stream([]))).rejects.toThrow(
      'redis unavailable',
    );
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
  test('disconnect after the snapshot releases the live subscriber', async () => {
    let close = () => {};
    readSnapshot = async () => ({});
    await new RealtimeProgressVideo(null as any).execute(
      stream([], (cb) => {
        close = cb;
      }),
    );
    close();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
  test('forwards malformed snapshot values unchanged', async () => {
    const sent: string[] = [];
    readSnapshot = async () => ({ '1': 'not-json' });
    await new RealtimeProgressVideo(null as any).execute(stream(sent));
    expect(sent).toEqual(['data: not-json\n\n']);
  });
});

test('newer snapshot is not replaced by an older event buffered during snapshot', async () => {
  const sent: string[] = [];
  readSnapshot = async () => {
    listener({ id: 1, status: 'processing', percent: 50, updatedAt: '2026-01-01T00:00:00Z' });
    return {
      '1': JSON.stringify({
        id: 1,
        status: 'ready',
        percent: 100,
        updatedAt: '2026-01-01T00:00:01Z',
      }),
    };
  };
  await new RealtimeProgressVideo(null as any).execute(stream(sent));
  expect(sent.map((s) => JSON.parse(s.slice(6))).map((event) => event.status)).toEqual(['ready']);
});

test('orders same-timestamp snapshot and buffered progress by generation and sequence', async () => {
  const sent: string[] = [];
  readSnapshot = async () => {
    listener({
      id: 1,
      dispatchId: 3,
      revision: 1,
      sequence: 9,
      status: 'processing',
      updatedAt: '2026-01-01T00:00:00Z',
    });
    return {
      '1': JSON.stringify({
        id: 1,
        dispatchId: 3,
        revision: 2,
        sequence: 10,
        status: 'ready',
        updatedAt: '2026-01-01T00:00:00Z',
      }),
    };
  };
  await new RealtimeProgressVideo(null as any).execute(stream(sent));
  expect(sent.map((s) => JSON.parse(s.slice(6))).map((event) => event.status)).toEqual(['ready']);
});

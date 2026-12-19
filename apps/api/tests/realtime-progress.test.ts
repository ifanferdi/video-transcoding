import { beforeEach, describe, expect, mock, test } from 'bun:test';

let listener: (event: any) => void;
let readSnapshot: () => Promise<Record<string, string>>;
const unsubscribe = mock(() => {});
mock.module('@/use-cases/_base-use-case', () => ({ default: class {
  repositories = { tools: { redisRepository: { hgetall: () => readSnapshot() } } };
}}));
mock.module('@/infrastructure/redis/progress-hub', () => ({ default: {
  subscribe: async (callback: typeof listener) => { listener = callback; return unsubscribe; },
}}));
mock.module('@/infrastructure/sse/sse-registry', () => ({ default: { add: () => () => {} } }));
const { default: RealtimeProgressVideo } = await import('../src/use-cases/video/realtime-progress-video');

describe('progress stream', () => {
  beforeEach(() => unsubscribe.mockClear());
  test('delivers changes during snapshot without replaying an older snapshot for the same video', async () => {
    const sent: string[] = [];
    const newer = { id: 1, status: 'ready', percent: 100, updatedAt: '2026-01-01' };
    readSnapshot = async () => {
      listener(newer);
      return { '1': JSON.stringify({ ...newer, status: 'processing' }), '2': JSON.stringify({ id: 2, status: 'processing' }) };
    };
    const response = { write: (s: string) => sent.push(s), on: () => {} };
    await new RealtimeProgressVideo(null as any).execute({ res: response as any });
    expect(sent.map(s => JSON.parse(s.slice(6)))).toEqual([{ id: 2, status: 'processing' }, newer]);
    listener({ id: 2, status: 'failed', percent: 0 });
    expect(JSON.parse(sent[2].slice(6)).status).toBe('failed');
  });
  test('unsubscribes when loading the snapshot fails', async () => {
    readSnapshot = async () => { throw new Error('redis unavailable'); };
    await expect(new RealtimeProgressVideo(null as any).execute({ res: { write() {}, on() {} } as any })).rejects.toThrow('redis unavailable');
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

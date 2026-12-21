import { expect, test } from 'bun:test';
import { TerminalProgressDispatcher } from '../src/use-cases/transcode/terminal-progress-dispatcher';

test('a failing batch does not starve later events and is retried after wrapping', async () => {
  const pending = Array.from({ length: 101 }, (_, i) => ({ id: i + 1, videoId: i + 1, dispatchId: i + 1, revision: 1, attempt: 1, status: 'ready', percent: 100, createdAt: new Date() }));
  const delivered: number[] = [];
  const calls: number[] = [];
  const db = {
    terminalProgressOutbox: {
      findMany: async ({ where }: any) => pending.filter((item) => item.id > where.id.gt && !delivered.includes(item.id)).slice(0, 100),
      updateMany: async ({ where }: any) => { delivered.push(where.id); },
    },
    video: { findUnique: async () => ({}) },
    transcodeDispatch: { findUnique: async ({ where }: any) => ({ videoId: where.id, revision: 1, attempt: 1 }) },
  };
  const redis = { publishProgressFenced: async (_key: string, _channel: string, id: number) => { calls.push(id); if (id < 101) throw new Error('fixture failure'); } };
  const dispatcher = new TerminalProgressDispatcher(redis as any, db as any);
  await dispatcher.flush();
  await dispatcher.flush();
  expect(delivered).toEqual([101]);
  await dispatcher.flush();
  expect(calls.filter((id) => id === 1)).toHaveLength(2);
});

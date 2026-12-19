import { expect, test } from 'bun:test';
import { TerminalProgressDispatcher } from '../src/use-cases/transcode/terminal-progress-dispatcher';
test('retries publisher failures and skips stale revisions', async () => {
  let deliveredAt: Date | null = null, revision = 1, fail = true;
  const sent: string[] = [];
  const item = { id: 1, videoId: 7, dispatchId: 4, revision: 1, attempt: 1, percent: 100, status: 'ready', createdAt: new Date() };
  const db = { terminalProgressOutbox: { findMany: async () => deliveredAt ? [] : [item], updateMany: async () => { deliveredAt = new Date(); } }, video: { findUnique: async () => ({ thumbnailKey: null }) }, transcodeDispatch: { findUnique: async () => ({ videoId: 7, revision, attempt: 1 }) } };
  const redis = { publishProgressFenced: async (...args: any[]) => { if (fail) throw Error('offline'); sent.push(args[7]); } };
  const dispatcher = new TerminalProgressDispatcher(redis as any, db as any);
  await dispatcher.flush(); expect(deliveredAt).toBeNull();
  fail = false; await dispatcher.flush(); expect(JSON.parse(sent[0]).status).toBe('ready');
  deliveredAt = null; revision = 2; await dispatcher.flush(); expect(sent).toHaveLength(1); expect(deliveredAt).not.toBeNull();
});

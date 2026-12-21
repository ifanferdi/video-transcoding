import { expect, test } from 'bun:test';
import type {
  AttemptCleanupIntent,
  CleanupStorage,
  DeferredAttemptCleanupRepository,
  DeferredVideoCleanupRepository,
} from '../src/domain/repositories/deferred-cleanup.interface';
import { DeferredAttemptCleanup } from '../src/use-cases/delete/deferred-attempt-cleanup';
import { DeferredVideoCleanup } from '../src/use-cases/delete/deferred-video-cleanup';

const intent: AttemptCleanupIntent = {
  prefix: 'output/stale',
  videoId: 7,
  dispatchId: 11,
  revision: 3,
  attempt: 1,
};

test('attempt cleanup retains a failed storage cleanup for a later run', async () => {
  let checks = 0;
  let calls = 0;
  let unavailable = true;
  const repository: DeferredAttemptCleanupRepository = {
    listDueAttempts: async (cursor) => (cursor < intent.prefix ? [intent] : []),
    cleanAttempt: async (_intent, deletePrefix) => {
      calls++;
      await deletePrefix(`${intent.prefix}/`);
      checks++;
    },
  };
  const storage: Pick<CleanupStorage, 'deletePrefix'> = {
    deletePrefix: async () => {
      if (unavailable) {
        unavailable = false;
        throw new Error('storage unavailable');
      }
      return 1;
    },
  };
  const cleanup = new DeferredAttemptCleanup(repository, storage);

  await cleanup.run();
  expect(calls).toBe(1);
  expect(checks).toBe(0);
  await cleanup.run();
  expect(calls).toBe(2);
  expect(checks).toBe(1);
});

test('video cleanup retries storage failures and schedules the next successful check', async () => {
  let nextCheckAt: Date | undefined;
  let storageCalls = 0;
  let unavailable = true;
  const repository: DeferredVideoCleanupRepository = {
    listDueVideos: async () =>
      nextCheckAt && nextCheckAt.getTime() > Date.now()
        ? []
        : [{ sourceKey: 'uploads/2026/source.mp4', checks: 1 }],
    rescheduleVideo: async (_sourceKey, next) => {
      nextCheckAt = next;
    },
  };
  const storage: CleanupStorage = {
    deleteExact: async () => {
      storageCalls++;
      if (unavailable) {
        unavailable = false;
        throw new Error('storage unavailable');
      }
    },
    deletePrefix: async () => 1,
  };
  const cleanup = new DeferredVideoCleanup(repository, storage);

  await cleanup.run();
  expect(storageCalls).toBe(1);
  expect(nextCheckAt).toBeUndefined();

  const beforeSuccess = Date.now();
  await cleanup.run();
  expect(storageCalls).toBe(2);
  expect(nextCheckAt?.getTime()).toBeGreaterThanOrEqual(beforeSuccess + 2 * 60 * 60 * 1000);
  expect(nextCheckAt?.getTime()).toBeLessThanOrEqual(Date.now() + 2 * 60 * 60 * 1000);
});

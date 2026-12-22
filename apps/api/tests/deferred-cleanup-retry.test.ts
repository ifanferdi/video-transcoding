import { expect, test } from 'bun:test';
import type {
  CleanupStorage,
  DeferredVideoCleanupRepository,
} from '../src/domain/repositories/deferred-cleanup.interface';
import { DeferredVideoCleanup } from '../src/use-cases/delete/deferred-video-cleanup';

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

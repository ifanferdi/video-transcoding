import { expect, test } from 'bun:test';
import type {
  TranscodeDispatchQueue,
  TranscodeDispatchRepository,
} from '../src/domain/repositories/transcode-dispatch.interface';
import { TranscodeDispatcher } from '../src/use-cases/transcode/transcode-dispatcher';

const candidate = { id: 11, videoId: 7, revision: 3 };

function repository(): TranscodeDispatchRepository {
  return {
    pendingPage: async (cursor) => (cursor === 0 ? [candidate] : []),
    queuedPage: async () => [],
    expiredPage: async () => [],
    dispatchIfCurrent: async (_item, publish) => publish(),
  };
}

test('dispatcher retries a failed publication on a later flush', async () => {
  let publications = 0;
  const queue: TranscodeDispatchQueue = {
    publishJob: async () => {
      publications++;
      if (publications === 1) throw new Error('queue unavailable');
      return { getState: async () => 'waiting', retry: async () => {} };
    },
  };
  const dispatcher = new TranscodeDispatcher(queue, repository());

  await dispatcher.flush();
  expect(publications).toBe(1);
  await dispatcher.flush();
  expect(publications).toBe(2);
});

test('dispatcher retries an existing failed queue job', async () => {
  let retries = 0;
  const published: unknown[] = [];
  const queue: TranscodeDispatchQueue = {
    publishJob: async (...args) => {
      published.push(args);
      return {
        getState: async () => 'failed',
        retry: async () => {
          retries++;
        },
      };
    },
  };

  await new TranscodeDispatcher(queue, repository()).flush();

  expect(published).toEqual([
    ['transcode.jobs', { id: 7, dispatchId: 11, revision: 3 }, 0, false, false, 'transcode-11-3'],
  ]);
  expect(retries).toBe(1);
});

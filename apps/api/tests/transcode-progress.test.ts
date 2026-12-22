import { expect, test } from 'bun:test';
import TranscodeJobListener from '../src/use-cases/transcode/transcode-job-listener';
import type { Repositories } from '../src/domain/repositories/repositories.interface';

function fixture(status = 'queued') {
  const updates: Array<{ status?: string; [key: string]: unknown }> = [];
  const events: string[] = [];
  const video = { id: 1, status, sourceKey: 'videos/source/test.mp4', duration: 1, maxQuality: '360p' };
  const repositories = {
    videoRepository: {
      findOne: async () => video,
      markTranscodeProcessing: async () => { updates.push({ status: 'processing' }); return true; },
      update: async (data: { status?: string; [key: string]: unknown }) => { updates.push(data); return data; },
    },
    tools: { redisRepository: {
      hset: async () => {},
      hdel: async () => { events.push('clear'); },
      publish: async (_: string, payload: string) => { events.push(JSON.parse(payload).status); },
    } },
  };
  // This fixture supplies the repository methods exercised by the listener.
  return { worker: new TranscodeJobListener(repositories as unknown as Repositories), repositories, updates, events };
}

test('ready is committed before terminal progress is published and cleared', async () => {
  const { worker, updates, events } = fixture();
  Object.assign(worker, { processTranscodeJob: async () => ({ masterPlaylistKey: 'master', thumbnailKey: 'thumb' }) });
  await worker.execute({ id: 1 });
  expect(updates.map(x => x.status)).toEqual(['processing', 'ready']);
  expect(events).toEqual(['ready', 'clear']);
});

test('Redis publication failure does not overwrite ready', async () => {
  const { worker, repositories, updates, events } = fixture();
  repositories.tools.redisRepository.publish = async () => { throw new Error('offline'); };
  Object.assign(worker, { processTranscodeJob: async () => ({ masterPlaylistKey: 'master', thumbnailKey: 'thumb' }) });
  await worker.execute({ id: 1 });
  expect(updates.map(x => x.status)).toEqual(['processing', 'ready']);
  expect(events).toEqual(['clear']);
});

test('failed transcode records failure and rethrows for queue retry', async () => {
  const { worker, updates, events } = fixture('processing');
  Object.assign(worker, { processTranscodeJob: async () => { throw new Error('bad source'); } });
  await expect(worker.execute({ id: 1 })).rejects.toThrow('bad source');
  expect(updates.map(x => x.status)).toEqual(['processing', 'failed']);
  expect(events).toEqual(['failed', 'clear']);
});

test('ready and uploading videos are not claimed', async () => {
  for (const status of ['ready', 'uploading']) {
    const { worker, updates } = fixture(status);
    await worker.execute({ id: 1 });
    expect(updates).toEqual([]);
  }
});

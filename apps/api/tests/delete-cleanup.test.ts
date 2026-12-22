import { expect, test } from 'bun:test';
import { deleteVideoObjects } from '../src/use-cases/delete/delete-video-job-listener';
import DeleteVideo from '../src/use-cases/video/delete-video';
import { VideoStatus } from '../src/infrastructure/database/prisma/generated/enums';

test('cleanup deletes exactly the source key and the video output directory', async () => {
  const calls: string[] = [];
  const storage = {
    deleteExact: async (key: string) => { calls.push(`object:${key}`); },
    deletePrefix: async (key: string) => { calls.push(`prefix:${key}`); return 0; },
  };
  await deleteVideoObjects(storage as any, { id: 1, sourceKey: 'videos/source/2026/abc.mp4' });
  expect(calls).toEqual(['object:videos/source/2026/abc.mp4', 'prefix:videos/output/abc/']);
});

test('failed video deletion blocks retrying jobs and removes terminal jobs before objects', async () => {
  for (const state of ['delayed', 'failed', 'missing']) {
    const calls: string[] = [];
    const video = { id: 7, status: VideoStatus.failed, sourceKey: 'videos/source/abc.mp4' };
    const job = state === 'missing' ? undefined : {
      getState: async () => state,
      remove: async () => { calls.push('remove'); },
    };
    const repositories = {
      videoRepository: {
        findOne: async () => video,
        destroyAfterCleanup: async (_id: number, cleanup: (value: typeof video) => Promise<void>) => {
          await cleanup(video);
          calls.push('delete');
          return true;
        },
      },
      tools: {
        bullmqRepository: {
          getQueue: (name: string) => {
            expect(name).toBe('transcode.jobs');
            return { getJob: async (id: string) => {
              expect(id).toBe('transcode-video-7');
              return job;
            } };
          },
        },
        storageRepository: {
          deleteExact: async () => { calls.push('source'); },
          deletePrefix: async () => { calls.push('output'); return 0; },
        },
      },
    };
    // This fixture supplies only the repository methods used by deletion.
    const dependencies = repositories as unknown as ConstructorParameters<typeof DeleteVideo>[0];
    const execution = new DeleteVideo(dependencies).execute(7);
    if (state === 'delayed') {
      await expect(execution).rejects.toThrow('still retrying');
      expect(calls).toEqual([]);
    } else {
      await execution;
      expect(calls).toEqual(state === 'failed'
        ? ['remove', 'source', 'output', 'delete']
        : ['source', 'output', 'delete']);
    }
  }
});

test('storage errors propagate so cleanup can be retried', async () => {
  let attempts = 0;
  const storage = {
    deleteExact: async () => { attempts++; if (attempts === 1) throw new Error('offline'); },
    deletePrefix: async () => 0,
  };
  const job = { id: 1, sourceKey: 'videos/source/2026/abc.mp4' };
  await expect(deleteVideoObjects(storage as any, job)).rejects.toThrow('offline');
  await expect(deleteVideoObjects(storage as any, job)).resolves.toBeUndefined();
});

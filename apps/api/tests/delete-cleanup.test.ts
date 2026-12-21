import { expect, test } from 'bun:test';
import { deleteVideoObjects } from '../src/use-cases/delete/delete-video-job-listener';

test('cleanup deletes exactly the source key and the video output directory', async () => {
  const calls: string[] = [];
  const storage = {
    deleteExact: async (key: string) => { calls.push(`object:${key}`); },
    deletePrefix: async (key: string) => { calls.push(`prefix:${key}`); return 0; },
  };
  await deleteVideoObjects(storage as any, { id: 1, sourceKey: 'videos/source/2026/abc.mp4' });
  expect(calls).toEqual(['object:videos/source/2026/abc.mp4', 'prefix:videos/output/abc/']);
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

import { expect, test } from 'bun:test';
import AbortMultipartUpload from '../src/use-cases/video/upload/abort-multipart-upload';

test('failed storage abort retains record and index for retry', async () => {
  const entry = { id: 11, key: 'fixture/key', uploadId: 'upload', expiresAt: 1 };
  let fail = true;
  let removed = false;
  let indexRemoved = false;
  const repositories = {
    videoRepository: { listMultipartCleanup: async () => [{ ...entry, videoId: 11 }], removeMultipartCleanup: async () => {}, markMultipartAborted: async () => {}, destroyAfterCleanup: async (_: number, callback: any) => { await callback({ id: 11, sourceKey: entry.key, status: 'uploading' }); removed = true; return true; } },
    tools: {
      redisRepository: { hgetall: async () => ({ [entry.key]: JSON.stringify(entry) }), hdel: async () => { indexRemoved = true; }, delete: async () => {}, set: async () => {} },
      storageRepository: { isExist: async () => false, abortMultipartUpload: async () => { if (fail) throw new Error('offline'); } },
    },
  };
  const useCase = Object.assign(Object.create(AbortMultipartUpload.prototype), { repositories });
  await expect(useCase.execute(11, 'upload')).rejects.toThrow('offline');
  expect(removed).toBe(false); expect(indexRemoved).toBe(false);
  fail = false;
  await expect(useCase.execute(11, 'upload')).resolves.toMatchObject({ aborted: true });
  expect(removed).toBe(true); expect(indexRemoved).toBe(true);
});

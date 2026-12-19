import { ErrorBadRequest, ErrorConflict } from '@/helpers/error.helper';
import BaseUseCase from '@/use-cases/_base-use-case';

type CleanupEntry = { id?: number; key: string; uploadId?: string; expiresAt: number };

export default class AbortMultipartUpload extends BaseUseCase {
  async cleanupExpired(now = Date.now()) {
    const redis = this.repositories.tools.redisRepository;
    const entries = await redis.hgetall('multipart:cleanup');
    for (const value of Object.values(entries)) {
      try {
        const entry = JSON.parse(value) as CleanupEntry;
        if (entry.expiresAt > now) continue;
        const storage = this.repositories.tools.storageRepository;
        const video = await this.repositories.videoRepository.findBySourceKey(entry.key);
        const cleanup = async () => {
          if (await storage.isExist(entry.key)) throw new Error('COMPLETED_UPLOAD');
          const ids = entry.uploadId ? [entry.uploadId] : await storage.listMultipartUploadIds(entry.key);
          for (const uploadId of ids) {
            try { await storage.abortMultipartUpload(entry.key, uploadId); }
            catch (error) { if ((error as { name?: string }).name !== 'NoSuchUpload') throw error; }
          }
        };
        try {
          if (video) {
            await this.repositories.videoRepository.destroyAfterCleanup(video.id, async (locked) => {
              if (locked.status !== 'uploading' || locked.sourceKey !== entry.key) throw new Error('COMPLETED_UPLOAD');
              await cleanup();
            });
          } else await cleanup();
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'COMPLETED_UPLOAD') throw error;
        }
        if (entry.uploadId) await redis.delete(`multipart:${entry.uploadId}`);
        await redis.hdel('multipart:cleanup', entry.key);
      } catch (error) {
        console.error('Multipart cleanup failed; retained for retry', error);
      }
    }
  }

  async execute(id: number, uploadId: string) {
    const redis = this.repositories.tools.redisRepository;
    const entries = await redis.hgetall('multipart:cleanup');
    const entry = Object.values(entries).map((value) => JSON.parse(value) as CleanupEntry)
      .find((value) => value.id === id && value.uploadId === uploadId);
    if (!entry) throw new ErrorBadRequest('Invalid upload session.');
    const deleted = await this.repositories.videoRepository.destroyAfterCleanup(id, async (video) => {
      if (video.status !== 'uploading' || video.sourceKey !== entry.key)
        throw new ErrorConflict('The upload can no longer be aborted.');
      const storage = this.repositories.tools.storageRepository;
      if (await storage.isExist(entry.key)) throw new ErrorConflict('The upload is already complete.');
      try { await storage.abortMultipartUpload(entry.key, uploadId); }
      catch (error) { if ((error as { name?: string }).name !== 'NoSuchUpload') throw error; }
    });
    await redis.delete(`multipart:${uploadId}`);
    await redis.hdel('multipart:cleanup', entry.key);
    return { id, aborted: true, alreadyAborted: !deleted };
  }
}

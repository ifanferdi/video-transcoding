import { ErrorBadRequest, ErrorConflict } from '@/helpers/error.helper';
import BaseUseCase from '@/use-cases/_base-use-case';

export default class AbortMultipartUpload extends BaseUseCase {
  async cleanupExpired(now = Date.now()) {
    const redis = this.repositories.tools.redisRepository;
    let cursor: string | undefined;
    for (;;) {
      const entries = await this.repositories.videoRepository.listExpiredMultipartCleanup(new Date(now), cursor);
      if (!entries.length) break;
      for (const entry of entries) {
      try {
        if (entry.aborted) {
          const removed = await this.repositories.videoRepository.removeExpiredMultipartCleanup(entry.key, new Date(now), true);
          if (removed.count) {
            if (entry.uploadId) await redis.delete(`multipart:${entry.uploadId}`);
            await redis.hdel('multipart:cleanup', entry.key);
          }
          continue;
        }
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
        const removed = await this.repositories.videoRepository.removeExpiredMultipartCleanup(entry.key, new Date(now), false);
        if (removed.count) {
          if (entry.uploadId) await redis.delete(`multipart:${entry.uploadId}`);
          await redis.hdel('multipart:cleanup', entry.key);
        }
      } catch (error) {
        console.error('Multipart cleanup failed; retained for retry', error);
      }
      }
      cursor = entries[entries.length - 1].key;
      if (entries.length < 100) break;
    }
  }

  async execute(id: number, uploadId: string) {
    const redis = this.repositories.tools.redisRepository;
    const entry = await this.repositories.videoRepository.findMultipartByUpload(id, uploadId);
    if (!entry) {
      const aborted = await redis.get<{ id: number }>(`multipart:aborted:${uploadId}`);
      if (aborted?.id === id) return { id, aborted: true, alreadyAborted: true };
      throw new ErrorBadRequest('Invalid upload session.');
    }
    if (entry.aborted) return { id, aborted: true, alreadyAborted: true };
    const deleted = await this.repositories.videoRepository.destroyAfterCleanup(id, async (video) => {
      if (video.status !== 'uploading' || video.sourceKey !== entry.key)
        throw new ErrorConflict('The upload can no longer be aborted.');
      const storage = this.repositories.tools.storageRepository;
      if (await storage.isExist(entry.key)) throw new ErrorConflict('The upload is already complete.');
      try { await storage.abortMultipartUpload(entry.key, uploadId); }
      catch (error) { if ((error as { name?: string }).name !== 'NoSuchUpload') throw error; }
    }, entry.key);
    await redis.set(`multipart:aborted:${uploadId}`, { id }, 24 * 60 * 60);
    await redis.delete(`multipart:${uploadId}`);
    await redis.hdel('multipart:cleanup', entry.key);
    return { id, aborted: true, alreadyAborted: !deleted };
  }
}

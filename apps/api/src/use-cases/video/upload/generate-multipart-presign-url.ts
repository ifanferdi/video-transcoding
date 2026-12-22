import config from '@/config/storage.config';
import { ErrorBadRequest } from '@/helpers/error.helper';
import type { Video } from '@/infrastructure/database/prisma/generated/client';
import { VideoStatus } from '@/infrastructure/database/prisma/generated/enums';
import BaseUseCase from '@/use-cases/_base-use-case';
import { CreateMultipartDto, validateVideoExtension } from '@/validations/video-validation';
import { randomUUID } from 'crypto';
/**
 * Fase 5 — Multipart upload init untuk file besar.
 * Flow: create video record + GenerateMultipartPresignUrl → uploadId.
 * Client minta presigned URL per-part via /parts/presign, lalu complete.
 */
export default class GenerateMultipartPresignUrl extends BaseUseCase {
  private get redisRepository() {
    return this.repositories.tools.redisRepository;
  }

  async execute(body: CreateMultipartDto) {
    const { filename: title, fileSize, contentType, thumbnailTimestamp } = body;
    const chunkSize = config.video.multipartChunkSize;
    const totalParts = Math.ceil(fileSize / chunkSize);    
    if (!Number.isSafeInteger(totalParts) || totalParts < 1 || totalParts > 10000) {
      throw new ErrorBadRequest('Invalid multipart part count.');
    }
    const ext = validateVideoExtension(title);

    const sourceKey = `videos/source/${new Date().getFullYear()}/${randomUUID()}.${ext}`;

    // Durable index retains the source key even if storage succeeds but Redis
    // becomes unavailable before the upload ID can be recorded. A cleanup
    // worker can enumerate storage uploads for that exact key.
    const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
    await this.repositories.videoRepository.putMultipartCleanup({ key: sourceKey, expiresAt: new Date(expiresAt) });
    await this.redisRepository.hset('multipart:cleanup', sourceKey, { key: sourceKey, expiresAt });

    const uploadId = await this.repositories.tools.storageRepository.createMultipartUpload(
      sourceKey,
      contentType,
    );

    let video: Video | undefined;
    try {
    await this.redisRepository.hset('multipart:cleanup', sourceKey, { key: sourceKey, uploadId, expiresAt });
    await this.repositories.videoRepository.putMultipartCleanup({ key: sourceKey, uploadId, expiresAt: new Date(expiresAt) });
    video = await this.repositories.videoRepository.store({
      title,
      sourceKey,
      status: VideoStatus.uploading,
      thumbnailTimestamp,
    });

    await this.redisRepository.hset('multipart:cleanup', sourceKey, { id: video!.id, key: sourceKey, uploadId, expiresAt });
    await this.repositories.videoRepository.putMultipartCleanup({ key: sourceKey, videoId: video!.id, uploadId, expiresAt: new Date(expiresAt) });
    await this.redisRepository.set(
      `multipart:${uploadId}`,
      { id: video!.id, uploadId, key: sourceKey, totalParts },
      60 * 60 * 24,
    );

    const presignPartUrls = await Promise.all(
      Array.from(
        { length: totalParts },
        async (_, i) =>
          await this.repositories.tools.storageRepository.presignPartUrl(
            sourceKey,
            uploadId,
            i + 1,
          ),
      ),
    );

    return {
      ...video,
      upload: {
        key: sourceKey,
        uploadId,
        chunkSize,
        totalParts,
        expiresIn: config.expiredTime,
        presignPartUrls,
      },
    };
    } catch (error) {
      // Only remove the record after the remote upload has been aborted. If storage
      // is unavailable, retain any recorded session for later cleanup.
      try {
        await this.repositories.tools.storageRepository.abortMultipartUpload(sourceKey, uploadId);
        await this.redisRepository.delete(`multipart:${uploadId}`);
        if (video) await this.repositories.videoRepository.destroy(video.id);
        await this.redisRepository.hdel('multipart:cleanup', sourceKey);
        await this.repositories.videoRepository.removeMultipartCleanup(sourceKey);
      } catch (cleanupError) {
        console.error('Multipart initialization cleanup failed', { uploadId, sourceKey, cleanupError });
      }
      throw error;
    }
  }
}

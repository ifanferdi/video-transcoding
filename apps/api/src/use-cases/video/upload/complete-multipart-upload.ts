import { ErrorBadRequest, ErrorNotFound } from '@/helpers/error.helper';
import BaseUseCase from '@/use-cases/_base-use-case';
import { CompleteMultipartDto } from '@/validations/video-validation';
import { Repositories } from '@/domain/repositories/repositories.interface';
import CompleteUpload from './complete-upload';

export default class CompleteMultipartUpload extends BaseUseCase {
  constructor(repositories: Repositories, private readonly completeUpload: CompleteUpload) {
    super(repositories);
  }

  async execute(id: number, body: CompleteMultipartDto) {
    const result = await this.repositories.videoRepository.withLockedVideo(id, async (video) => {
      if (!['uploading', 'queued', 'processing', 'ready', 'failed'].includes(video.status))
        throw new ErrorBadRequest('Video cannot be completed.');
      return this.executeLocked(id, body, video.status === 'uploading');
    });
    if (!result) throw new ErrorNotFound('Video not found.');
    return { video: await this.completeUpload.execute(id) };
  }

  private async executeLocked(id: number, body: CompleteMultipartDto, uploading: boolean) {
    const { uploadId, parts } = body;

    const session = await this.getMultipartSession(uploadId);
    if (!session) throw new ErrorBadRequest('Invalid or expired uploadId.');

    if (session.id !== id) {
      throw new ErrorBadRequest('uploadId does not belong to this video.');
    }

    const video = await this.repositories.videoRepository.findOne({ id });
    if (!video) throw new ErrorNotFound('Video not found.');
    if (session.key !== video.sourceKey)
      throw new ErrorBadRequest('uploadId does not belong to this video.');
    const numbers = parts.map((part) => part.partNumber).sort((a, b) => a - b);
    if (numbers.length !== session.totalParts || numbers.some((number, index) => number !== index + 1))
      throw new ErrorBadRequest('Parts must include each upload part exactly once.');

    // A retry after a lost completion response may find the finished object already present.
    if (!(await this.repositories.tools.storageRepository.isExist(session.key)) && uploading) {
      try {
        await this.repositories.tools.storageRepository.completeMultipartUpload(
          session.key,
          uploadId,
          parts,
        );
      } catch (error) {
        // A concurrent completion may have consumed the upload after our HEAD.
        if ((error as { name?: string }).name !== 'NoSuchUpload' ||
            !(await this.repositories.tools.storageRepository.isExist(session.key))) throw error;
      }
    }

    const isExist = await this.repositories.tools.storageRepository.isExist(session.key);
    if (!isExist) throw new ErrorBadRequest('Upload verification failed. Source object missing.');

    await this.repositories.tools.redisRepository.hdel('multipart:cleanup', session.key);
    await this.repositories.videoRepository.removeMultipartCleanup(session.key);

    // Keep the session until its TTL so a lost response can be retried.

    return { video };
  }

  private async getMultipartSession(uploadId: string) {
    const redisRepository = this.repositories.tools.redisRepository;

    if (redisRepository) {
      return redisRepository.get<{ id: number; key: string; totalParts: number }>(`multipart:${uploadId}`);
    }

    return null;
  }
}

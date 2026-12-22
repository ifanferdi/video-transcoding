import { ErrorBadRequest, ErrorNotFound } from '@/helpers/error.helper';
import {
  filterRenditionsByHeight,
  getVideoDimensions,
  getVideoDuration,
} from '@/helpers/transcode.helper';
import { VideoStatus } from '@/infrastructure/database/prisma/generated/enums';
import BaseUseCase from '@/use-cases/_base-use-case';
export interface TranscodeJobMessage {
  id: number;
}

export default class CompleteUpload extends BaseUseCase {
  async execute(id: number) {
    const video = await this.repositories.videoRepository.findOne({ id });
    if (!video) throw new ErrorNotFound('Video not found.');

    if (video.status === VideoStatus.processing || video.status === VideoStatus.ready) return video;

    if (video.status !== VideoStatus.queued) {
      if (video.status !== VideoStatus.uploading && video.status !== VideoStatus.failed)
        throw new ErrorBadRequest(`Video already ${video.status}.`);

      const sourceKey = video.sourceKey;
      if (!(await this.repositories.tools.storageRepository.isExist(sourceKey)))
        throw new ErrorBadRequest('Source file not found in storage. Upload not complete.');

      const { duration, maxQuality } = await this.inspectSource(sourceKey);
      await this.repositories.videoRepository.markTranscodeQueued(id, duration, maxQuality);
    }

    const updated = await this.repositories.videoRepository.withLockedVideo(id, async (current) => {
      if (current.status === VideoStatus.processing || current.status === VideoStatus.ready) return current;
      if (current.status !== VideoStatus.queued)
        throw new ErrorBadRequest(`Video is ${current.status}.`);

      const queue = this.repositories.tools.bullmqRepository;
      const jobId = `transcode-video-${id}`;
      const job = await queue.getQueue('transcode.jobs').getJob(jobId);
      if (job && await job.getState() === 'failed') await job.remove();
      await queue.publishJob('transcode.jobs', { id }, 0, true, false, jobId);
      return current;
    });
    if (!updated) throw new ErrorNotFound('Video not found.');
    return updated;
  }

  /**
   * ffprobe langsung ke object di storage (HTTP range), tanpa download penuh.
   * maxQuality = rendition tertinggi yang tidak melebihi resolusi source.
   */
  private async inspectSource(sourceKey: string) {
    const sourceUrl = await this.repositories.tools.storageRepository.getInternalUrl(sourceKey);

    const [duration, { height }] = await Promise.all([
      getVideoDuration(sourceUrl),
      getVideoDimensions(sourceUrl),
    ]);

    return {
      duration: Math.round(duration),
      maxQuality: filterRenditionsByHeight(height)[0].name,
    };
  }
}

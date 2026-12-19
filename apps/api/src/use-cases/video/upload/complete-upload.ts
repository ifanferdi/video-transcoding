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
  dispatchId: number;
  revision: number;
}

export default class CompleteUpload extends BaseUseCase {
  async execute(id: number) {
    const video = await this.repositories.videoRepository.findOne({ id });
    if (!video) throw new ErrorNotFound('Video not found.');

    if (video.status === VideoStatus.queued || video.status === VideoStatus.processing || video.status === VideoStatus.ready) return video;

    if (video.status !== VideoStatus.uploading && video.status !== VideoStatus.failed)
      throw new ErrorBadRequest(`Video already ${video.status}.`);

    const sourceKey = video.sourceKey;

    // pastikan source file benar-benar sudah ter-upload sebelum enqueue
    const isExist = await this.repositories.tools.storageRepository.isExist(sourceKey);
    if (!isExist)
      throw new ErrorBadRequest('Source file not found in storage. Upload not complete.');

    const { duration, maxQuality } = await this.inspectSource(sourceKey);

    // simpan metadata dulu supaya worker langsung membaca nilai final,
    // bukan hasil balapan dengan enqueue job
    await this.repositories.videoRepository.claimTranscode(id, duration, maxQuality);
    const updated = await this.repositories.videoRepository.findOne({ id });
    if (!updated) throw new ErrorNotFound('Video not found.');
    if (updated.status !== VideoStatus.queued && updated.status !== VideoStatus.processing && updated.status !== VideoStatus.ready)
      throw new ErrorBadRequest(`Video is ${updated.status}.`);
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

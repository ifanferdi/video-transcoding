import { ErrorConflict, ErrorNotFound } from '@/helpers/error.helper';
import { VideoStatus } from '@/infrastructure/database/prisma/generated/enums';
import BaseUseCase from '@/use-cases/_base-use-case';
import { deleteVideoObjects } from '@/use-cases/delete/delete-video-job-listener';

export default class DeleteVideo extends BaseUseCase {
  async execute(id: number) {
    const repo = this.repositories.videoRepository;
    const current = await repo.findOne({ id });
    if (!current) throw new ErrorNotFound('Video not found.');
    if (current.status === VideoStatus.uploading) {
      const outcome = await repo.scheduleSingleCleanupAndDelete(id);
      if (outcome === 'scheduled') return { id, message: 'Video cleanup scheduled.', pendingCleanup: true };
      if (outcome === 'missing') throw new ErrorNotFound('Video not found.');
      if (outcome === 'multipart') throw new ErrorConflict('Abort the multipart upload before deleting this video.');
      throw new ErrorConflict('Video changed while deletion was being requested. Try again.');
    }
    const deleted = await repo.destroyAfterCleanup(id, async (video) => {
      if (video.status === VideoStatus.uploading)
        throw new ErrorConflict('Abort the upload before deleting this video.');
      if (video.status === VideoStatus.queued || video.status === VideoStatus.processing)
        throw new ErrorConflict(`Video is ${video.status}. Wait for the job to finish before deleting.`);
      if (video.status === VideoStatus.failed) {
        const intent = await repo.findTranscodeDispatch(id);
        if (!intent) throw new ErrorConflict('Cannot verify the state of this legacy transcode job.');
        const job = await this.repositories.tools.bullmqRepository.getQueue('transcode.jobs').getJob(`transcode-${intent.id}-${intent.revision}`);
        if (job) {
          if (await job.getState() !== 'failed') throw new ErrorConflict('The transcode job is still retrying.');
          await job.remove();
        }
      }
      await deleteVideoObjects(this.repositories.tools.storageRepository, { id, sourceKey: video.sourceKey });
    });
    if (!deleted) throw new ErrorNotFound('Video not found.');
    return { id, message: 'Video deleted.' };
  }
}

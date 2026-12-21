import QueueWorker from '@/adapters/events';
import VideoController from '@/adapters/http/controller/video-controller';
import express from '@/adapters/http/webserver/express';
import { Controllers } from '@/domain/adapters/controller.interface';
import { Repositories } from '@/domain/repositories/repositories.interface';
import { UseCases } from '@/domain/use-cases/use-case.interface';
import progressHub from '@/infrastructure/redis/progress-hub';
import RedisConnection from '@/infrastructure/redis/redis-connection';
import sseRegistry from '@/infrastructure/sse/sse-registry';
import BullMqRepository from '@/repositories/bullmq/bullmq-repository';
import DeferredCleanupRepository from '@/repositories/database/deferred-cleanup-repository';
import PrismaProgressOutboxRepository from '@/repositories/database/progress-outbox-repository';
import PrismaTranscodeDispatchRepository from '@/repositories/database/transcode-dispatch-repository';
import VideoRepository from '@/repositories/database/video-repository';
import S3StorageRepository from '@/repositories/filesystem/s3-storage-repository';
import RedisRepository from '@/repositories/redis/redis-repository';
import { Express } from 'express';
import { DeferredAttemptCleanup } from './use-cases/delete/deferred-attempt-cleanup';
import { DeferredVideoCleanup } from './use-cases/delete/deferred-video-cleanup';
import DeleteVideoJobListener from './use-cases/delete/delete-video-job-listener';
import { ProgressOutboxDispatcher } from './use-cases/transcode/progress-outbox-dispatcher';
import { TranscodeDispatcher } from './use-cases/transcode/transcode-dispatcher';
import TranscodeJobListener from './use-cases/transcode/transcode-job-listener';
import DeleteVideo from './use-cases/video/delete-video';
import FindAllVideo from './use-cases/video/find-all-video';
import FindByIdVideo from './use-cases/video/find-by-id-video';
import RealtimeProgressVideo from './use-cases/video/realtime-progress-video';
import AbortMultipartUpload from './use-cases/video/upload/abort-multipart-upload';
import CompleteMultipartUpload from './use-cases/video/upload/complete-multipart-upload';
import CompleteUpload from './use-cases/video/upload/complete-upload';
import GenerateMultipartPresignUrl from './use-cases/video/upload/generate-multipart-presign-url';
import GeneratePresignUrl from './use-cases/video/upload/generate-presign-url';
import PresignPartUrl from './use-cases/video/upload/presign-part-url';
import { runMultipartCleanup } from './use-cases/video/upload/run-multipart-cleanup';

export default async function bootstrap(app: Express) {
  const redisClient = await RedisConnection();
  const bullMqRepository = new BullMqRepository();
  const repositories = {
    videoRepository: new VideoRepository(),
    tools: {
      storageRepository: new S3StorageRepository(),
      bullmqRepository: bullMqRepository,
      redisRepository: new RedisRepository(redisClient),
      progressHub,
    },
  };
  const useCases = setupUseCases(repositories);
  const controllers = setupControllers(useCases);

  const worker = new QueueWorker(useCases);
  bullMqRepository.subscribeJob('transcode.jobs', ({ data }) => worker.transcode(data));
  bullMqRepository.subscribeJob('delete.jobs', ({ data }) => worker.deleteVideo(data));

  const dispatcher = new TranscodeDispatcher(
    bullMqRepository,
    new PrismaTranscodeDispatchRepository(),
  );
  dispatcher.start();
  const progressDispatcher = new ProgressOutboxDispatcher(
    repositories.tools.redisRepository,
    new PrismaProgressOutboxRepository(),
  );
  progressDispatcher.start();

  const cleanupTimer = setInterval(
    () =>
      void runMultipartCleanup(() => useCases.videoUseCase.abortMultipartUpload.cleanupExpired()),
    60 * 60 * 1000,
  );
  const cleanupRepository = new DeferredCleanupRepository();
  const attemptCleanup = new DeferredAttemptCleanup(
    cleanupRepository,
    repositories.tools.storageRepository,
  );
  let attemptCleanupPending: Promise<void> | undefined;
  const runAttemptCleanup = () => {
    if (!attemptCleanupPending)
      attemptCleanupPending = attemptCleanup
        .run()
        .catch((error) => console.error('Attempt cleanup failed', error))
        .finally(() => {
          attemptCleanupPending = undefined;
        });
  };
  const attemptTimer = setInterval(runAttemptCleanup, 60 * 60 * 1000);
  runAttemptCleanup();
  const deferredCleanup = new DeferredVideoCleanup(
    cleanupRepository,
    repositories.tools.storageRepository,
  );
  const deferredTimer = setInterval(
    () =>
      void deferredCleanup.run().catch((error) => console.error('Deferred cleanup failed', error)),
    60 * 60 * 1000,
  );
  void deferredCleanup.run().catch((error) => console.error('Deferred cleanup failed', error));

  express(app, controllers, [
    bullMqRepository.getQueue('transcode.jobs'),
    bullMqRepository.getQueue('delete.jobs'),
  ]);

  // Graceful shutdown: tutup koneksi SSE, subscriber Redis, worker/queue
  return async () => {
    await dispatcher.stop();
    clearInterval(cleanupTimer);
    clearInterval(deferredTimer);
    clearInterval(attemptTimer);
    await attemptCleanupPending;
    sseRegistry.closeAll();
    await progressHub.close();
    await bullMqRepository.close();
    await progressDispatcher.stop();
    await progressDispatcher
      .flush()
      .catch((error) => console.error('Unable to flush progress outbox', error));
  };
}

function setupUseCases(repositories: Repositories): UseCases {
  return {
    videoUseCase: {
      findAllVideo: new FindAllVideo(repositories),
      findByIdVideo: new FindByIdVideo(repositories),
      generatePresignUrl: new GeneratePresignUrl(repositories),
      GenerateMultipartPresignUrl: new GenerateMultipartPresignUrl(repositories),
      presignPartUrl: new PresignPartUrl(repositories),
      completeMultipartUpload: new CompleteMultipartUpload(repositories),
      completeUpload: new CompleteUpload(repositories),
      abortMultipartUpload: new AbortMultipartUpload(repositories),
      realtimeProgressVideo: new RealtimeProgressVideo(repositories),
      deleteVideo: new DeleteVideo(repositories),
    },
    transcodeUseCase: { transcodeJobListener: new TranscodeJobListener(repositories) },
    deleteUseCase: { deleteVideoJobListener: new DeleteVideoJobListener(repositories) },
  };
}

function setupControllers(useCases: UseCases): Controllers {
  return {
    videoController: new VideoController(useCases),
  };
}

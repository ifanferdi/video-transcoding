import QueueWorker from '@/adapters/events';
import VideoController from '@/adapters/http/controller/video-controller';
import express from '@/adapters/http/webserver/express';
import { Controllers } from '@/domain/adapters/controller.interface';
import { UseCases } from '@/domain/use-cases/use-case.interface';
import progressHub from '@/infrastructure/redis/progress-hub';
import RedisConnection from '@/infrastructure/redis/redis-connection';
import RedisRepository from '@/repositories/redis/redis-repository';
import { TerminalProgressDispatcher } from '@/use-cases/transcode/terminal-progress-dispatcher';
import sseRegistry from '@/infrastructure/sse/sse-registry';
import BullMqRepository from '@/repositories/bullmq/bullmq-repository';
import { Express } from 'express';
import DeleteVideoJobListener from './use-cases/delete/delete-video-job-listener';
import { DeferredAttemptCleanup } from './use-cases/delete/deferred-attempt-cleanup';
import { DeferredVideoCleanup } from './use-cases/delete/deferred-video-cleanup';
import TranscodeJobListener from './use-cases/transcode/transcode-job-listener';
import { TranscodeDispatcher } from './use-cases/transcode/transcode-dispatcher';
import DeleteVideo from './use-cases/video/delete-video';
import FindAllVideo from './use-cases/video/find-all-video';
import FindByIdVideo from './use-cases/video/find-by-id-video';
import RealtimeProgressVideo from './use-cases/video/realtime-progress-video';
import CompleteMultipartUpload from './use-cases/video/upload/complete-multipart-upload';
import CompleteUpload from './use-cases/video/upload/complete-upload';
import AbortMultipartUpload from './use-cases/video/upload/abort-multipart-upload';
import { runMultipartCleanup } from './use-cases/video/upload/run-multipart-cleanup';
import GenerateMultipartPresignUrl from './use-cases/video/upload/generate-multipart-presign-url';
import GeneratePresignUrl from './use-cases/video/upload/generate-presign-url';
import PresignPartUrl from './use-cases/video/upload/presign-part-url';

export default async function bootstrap(app: Express) {
  const useCases = await setupUseCases();
  const controllers = setupControllers(useCases);
  const terminalRedis = await RedisConnection();
  const terminalDispatcher = new TerminalProgressDispatcher(new RedisRepository(terminalRedis));
  terminalDispatcher.start();

  const bullMqRepository = new BullMqRepository();
  const worker = new QueueWorker(useCases, bullMqRepository);
  worker.listenTranscodingQueue();
  worker.listenDeleteQueue();
  const dispatcher = new TranscodeDispatcher(bullMqRepository);
  dispatcher.start();
  const cleanupTimer = setInterval(() => void runMultipartCleanup(() => useCases.videoUseCase.abortMultipartUpload.cleanupExpired()), 60 * 60 * 1000);
  const attemptCleanup = new DeferredAttemptCleanup();
  let attemptCleanupPending: Promise<void> | undefined;
  const runAttemptCleanup = () => {
    if (!attemptCleanupPending) attemptCleanupPending = attemptCleanup.run()
      .catch(error => console.error('Attempt cleanup failed', error))
      .finally(() => { attemptCleanupPending = undefined; });
  };
  const attemptTimer = setInterval(runAttemptCleanup, 60 * 60 * 1000);
  runAttemptCleanup();
  const deferredCleanup = new DeferredVideoCleanup();
  const deferredTimer = setInterval(() => void deferredCleanup.run().catch((error) => console.error('Deferred cleanup failed', error)), 60 * 60 * 1000);
  void deferredCleanup.run().catch((error) => console.error('Deferred cleanup failed', error));

  express(app, controllers, useCases, bullMqRepository);

  // Graceful shutdown: tutup koneksi SSE, subscriber Redis, worker/queue
  return async () => {
    await terminalDispatcher.stop();
    terminalRedis.close();
    await dispatcher.stop();
    clearInterval(cleanupTimer);
    clearInterval(deferredTimer);
    clearInterval(attemptTimer);
    await attemptCleanupPending;
    sseRegistry.closeAll();
    await progressHub.close();
    await bullMqRepository.close();
  };
}

async function setupUseCases(): Promise<UseCases> {
  const redisClient = await RedisConnection();

  return {
    videoUseCase: {
      findAllVideo: new FindAllVideo(redisClient),
      findByIdVideo: new FindByIdVideo(redisClient),
      generatePresignUrl: new GeneratePresignUrl(redisClient),
      GenerateMultipartPresignUrl: new GenerateMultipartPresignUrl(redisClient),
      presignPartUrl: new PresignPartUrl(redisClient),
      completeMultipartUpload: new CompleteMultipartUpload(redisClient),
      completeUpload: new CompleteUpload(redisClient),
      abortMultipartUpload: new AbortMultipartUpload(redisClient),
      realtimeProgressVideo: new RealtimeProgressVideo(redisClient),
      deleteVideo: new DeleteVideo(redisClient),
    },
    transcodeUseCase: { transcodeJobListener: new TranscodeJobListener(redisClient) },
    deleteUseCase: { deleteVideoJobListener: new DeleteVideoJobListener(redisClient) },
  };
}

function setupControllers(useCases: UseCases): Controllers {
  return {
    videoController: new VideoController(useCases),
  };
}

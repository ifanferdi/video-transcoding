import { RedisClient } from 'bun';
import { expect, test } from 'bun:test';
import type { Repositories } from '../src/domain/repositories/repositories.interface';
import { prisma } from '../src/infrastructure/database/prisma/prisma';
import BullMqRepository from '../src/repositories/bullmq/bullmq-repository';
import VideoRepository from '../src/repositories/database/video-repository';
import RedisRepository from '../src/repositories/redis/redis-repository';
import CompleteMultipartUpload from '../src/use-cases/video/upload/complete-multipart-upload';
import CompleteUpload from '../src/use-cases/video/upload/complete-upload';

const needsDatabase = !process.env.DATABASE_URL?.includes('/durable_test');
const needsQueue = needsDatabase || !process.env.REDIS_URL?.endsWith('/14');

let sharedRedis: RedisRepository | undefined;
let sharedQueue: BullMqRepository | undefined;

async function clients() {
  if (!sharedRedis) {
    const redisClient = new RedisClient(process.env.REDIS_URL!);
    await redisClient.connect();
    sharedRedis = new RedisRepository(redisClient);
  }
  sharedQueue ??= new BullMqRepository();
  return { redis: sharedRedis, queue: sharedQueue };
}

async function producerFixture() {
  const video = await prisma.video.create({
    data: { title: 'direct queue fixture', sourceKey: `fixture/${crypto.randomUUID()}.mp4` },
  });
  const uploadId = crypto.randomUUID();
  const { redis, queue } = await clients();
  const repo = new VideoRepository();
  let objectExists = false;
  let failStorage = false;
  let completions = 0;
  const storage = {
    isExist: async () => objectExists,
    completeMultipartUpload: async () => {
      completions++;
      if (failStorage) throw new Error('storage unavailable');
      objectExists = true;
    },
  };
  const repositories = {
    videoRepository: repo,
    tools: { storageRepository: storage, redisRepository: redis, bullmqRepository: queue },
  } as unknown as Repositories;
  const complete = new CompleteUpload(repositories);
  // Source inspection is unrelated to queue integration and would require ffprobe.
  Object.assign(complete, { inspectSource: async () => ({ duration: 10, maxQuality: '360p' }) });
  const multipart = new CompleteMultipartUpload(repositories, complete);
  const parts = [{ partNumber: 1, etag: '"fixture"' }];
  const jobId = `transcode-video-${video.id}`;
  const bullQueue = queue.getQueue('transcode.jobs');

  return {
    video, uploadId, parts, redis, repo, queue, bullQueue, repositories, complete, multipart, jobId,
    setObjectExists: (value: boolean) => { objectExists = value; },
    setStorageFailure: (value: boolean) => { failStorage = value; },
    completionCount: () => completions,
    async session() {
      await redis.set(`multipart:${uploadId}`, { id: video.id, key: video.sourceKey, totalParts: 1 }, 3600);
      await redis.hset('multipart:cleanup', video.sourceKey, { id: video.id });
      await repo.putMultipartCleanup({ key: video.sourceKey, videoId: video.id, uploadId, expiresAt: new Date(Date.now() + 3600000) });
    },
    async assertOneJob() {
      const job = await bullQueue.getJob(jobId);
      expect(job?.data).toEqual({ id: video.id });
      expect(await job?.getState()).toBe('waiting');
      const jobs = await bullQueue.getJobs(['wait', 'active', 'delayed', 'failed']);
      expect(jobs.filter((item) => item.data.id === video.id)).toHaveLength(1);
    },
    async cleanup() {
      const job = await bullQueue.getJob(jobId);
      if (job) await job.remove();
      await redis.delete(`multipart:${uploadId}`);
      await redis.hdel('multipart:cleanup', video.sourceKey);
      await repo.removeMultipartCleanup(video.sourceKey);
      await prisma.video.deleteMany({ where: { id: video.id } });
    },
  };
}

test.skipIf(needsQueue)('single completion publishes one job across concurrent retries', async () => {
  const f = await producerFixture();
  try {
    f.setObjectExists(true);
    await Promise.all(Array.from({ length: 4 }, () => f.complete.execute(f.video.id)));
    await f.complete.execute(f.video.id);
    expect(await prisma.video.findUnique({ where: { id: f.video.id } })).toMatchObject({
      status: 'queued', duration: 10, maxQuality: '360p',
    });
    await f.assertOneJob();
  } finally {
    await f.cleanup();
  }
});

test.skipIf(needsQueue)('multipart completion publishes directly and retries share the single-upload job', async () => {
  const f = await producerFixture();
  try {
    await f.session();
    await f.multipart.execute(f.video.id, { uploadId: f.uploadId, parts: f.parts });
    await f.assertOneJob();
    await Promise.all([
      f.multipart.execute(f.video.id, { uploadId: f.uploadId, parts: f.parts }),
      f.multipart.execute(f.video.id, { uploadId: f.uploadId, parts: f.parts }),
      f.complete.execute(f.video.id),
    ]);
    expect(f.completionCount()).toBe(1);
    await f.assertOneJob();
  } finally {
    await f.cleanup();
  }
});

test.skipIf(needsQueue)('multipart rejects invalid sessions and storage failures without publishing', async () => {
  const f = await producerFixture();
  try {
    await expect(f.multipart.execute(f.video.id, { uploadId: f.uploadId, parts: f.parts })).rejects.toThrow();
    await f.session();
    await expect(f.multipart.execute(f.video.id, { uploadId: f.uploadId, parts: [] })).rejects.toThrow();
    f.setStorageFailure(true);
    await expect(f.multipart.execute(f.video.id, { uploadId: f.uploadId, parts: f.parts })).rejects.toThrow('storage unavailable');
    expect(await f.bullQueue.getJob(f.jobId)).toBeUndefined();
    expect(await prisma.video.findUnique({ where: { id: f.video.id } })).toMatchObject({ status: 'uploading' });
  } finally {
    await f.cleanup();
  }
});

test.skipIf(needsQueue)('Redis enqueue error preserves queued metadata for a retry', async () => {
  const f = await producerFixture();
  try {
    f.setObjectExists(true);
    f.repositories.tools.bullmqRepository = {
      getQueue: (name) => f.queue.getQueue(name),
      publishJob: async () => { throw new Error('Redis unavailable during publish'); },
    };
    await expect(f.complete.execute(f.video.id)).rejects.toThrow('Redis unavailable during publish');
    expect(await prisma.video.findUnique({ where: { id: f.video.id } })).toMatchObject({
      status: 'queued', duration: 10, maxQuality: '360p',
    });
    expect(await f.bullQueue.getJob(f.jobId)).toBeUndefined();
    f.repositories.tools.bullmqRepository = f.queue;
    await f.complete.execute(f.video.id);
    await f.assertOneJob();
  } finally {
    await f.cleanup();
  }
});

test.skipIf(needsDatabase)('completion and delete cannot both claim an uploading video', async () => {
  const video = await prisma.video.create({ data: { title: 'race', sourceKey: `fixture/${crypto.randomUUID()}` } });
  const repo = new VideoRepository();
  try {
    const [claimed, deleted] = await Promise.all([
      repo.markTranscodeQueued(video.id, 10, '360p'),
      repo.destroyIfStatus(video.id, 'uploading'),
    ]);
    expect(Number(claimed) + Number(deleted)).toBe(1);
  } finally {
    await prisma.video.deleteMany({ where: { id: video.id } });
  }
});

test.skipIf(needsDatabase)('failed cleanup retains the video for retry', async () => {
  const video = await prisma.video.create({ data: { title: 'cleanup', status: 'ready', sourceKey: `fixture/${crypto.randomUUID()}` } });
  const repo = new VideoRepository();
  try {
    await expect(repo.destroyAfterCleanup(video.id, async () => { throw new Error('offline'); })).rejects.toThrow('offline');
    expect(await prisma.video.findUnique({ where: { id: video.id } })).not.toBeNull();
    expect(await repo.destroyAfterCleanup(video.id, async () => {})).toBe(true);
  } finally {
    await prisma.video.deleteMany({ where: { id: video.id } });
  }
});

test.skipIf(needsDatabase)('multipart lock prevents concurrent cleanup', async () => {
  const video = await prisma.video.create({ data: { title: 'lock', sourceKey: `fixture/${crypto.randomUUID()}` } });
  const repo = new VideoRepository();
  const { promise: gate, resolve: release } = Promise.withResolvers<void>();
  const { promise: locked, resolve: entered } = Promise.withResolvers<void>();
  let cleanupStarted = false;
  try {
    const completing = repo.withLockedVideo(video.id, async () => { entered(); await gate; });
    await locked;
    const deleting = repo.destroyAfterCleanup(video.id, async () => { cleanupStarted = true; });
    await expect((async () => {
      await prisma.$queryRaw`SELECT id FROM videos WHERE id = ${video.id} FOR UPDATE NOWAIT`;
    })()).rejects.toThrow();
    expect(cleanupStarted).toBe(false);
    release();
    await Promise.all([completing, deleting]);
    expect(cleanupStarted).toBe(true);
  } finally {
    release();
    await prisma.video.deleteMany({ where: { id: video.id } });
  }
});

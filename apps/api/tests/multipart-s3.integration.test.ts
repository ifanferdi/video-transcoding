import { CreateBucketCommand, DeleteBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { RedisClient } from 'bun';
import { expect, test } from 'bun:test';
import { prisma } from '../src/infrastructure/database/prisma/prisma';
import DeferredCleanupRepository from '../src/repositories/database/deferred-cleanup-repository';
import VideoRepository from '../src/repositories/database/video-repository';
import S3StorageRepository from '../src/repositories/filesystem/s3-storage-repository';
import RedisRepository from '../src/repositories/redis/redis-repository';
import { DeferredVideoCleanup } from '../src/use-cases/delete/deferred-video-cleanup';
import AbortMultipartUpload from '../src/use-cases/video/upload/abort-multipart-upload';

test.skipIf(
  !process.env.DATABASE_URL?.includes('/durable_test') ||
    !process.env.REDIS_URL?.endsWith('/14') ||
    !process.env.S3_BUCKET?.startsWith('durable-fixture-'),
)('abort and expired cleanup remove only their own multipart uploads', async () => {
  const client = new S3Client({
    endpoint: process.env.S3_ENDPOINT,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: process.env.S3_ACCESS!, secretAccessKey: process.env.S3_SECRET! },
  });
  const bucket = process.env.S3_BUCKET!;
  await client.send(new CreateBucketCommand({ Bucket: bucket }));
  const redisClient = new RedisClient(process.env.REDIS_URL!);
  await redisClient.connect();
  const redis = new RedisRepository(redisClient);
  const storage = new S3StorageRepository();
  const repo = new VideoRepository();
  const useCase = Object.assign(Object.create(AbortMultipartUpload.prototype), {
    repositories: {
      videoRepository: repo,
      tools: { storageRepository: storage, redisRepository: redis },
    },
  });
  const prefix = `fixture/${crypto.randomUUID()}`;
  const first = `${prefix}.mp4`;
  const other = `${prefix}.mp4-neighbor`;
  let otherUpload = '';
  try {
    const uploadId = await storage.createMultipartUpload(first, 'video/mp4');
    otherUpload = await storage.createMultipartUpload(other, 'video/mp4');
    const video = await prisma.video.create({
      data: { title: 'fixture multipart', sourceKey: first },
    });
    await redis.hset('multipart:cleanup', first, {
      id: video.id,
      key: first,
      uploadId,
      expiresAt: Date.now() + 10000,
    });
    await repo.putMultipartCleanup({
      key: first,
      videoId: video.id,
      uploadId,
      expiresAt: new Date(Date.now() + 10000),
    });
    await expect(useCase.execute(video.id, uploadId)).resolves.toMatchObject({ aborted: true });
    expect(await storage.listMultipartUploadIds(first)).toEqual([]);
    expect(await storage.listMultipartUploadIds(other)).toEqual([otherUpload]);
    const singleKey = `videos/source/2026/${crypto.randomUUID()}.mp4`;
    const single = await prisma.video.create({
      data: { title: 'fixture single', sourceKey: singleKey },
    });
    expect(await repo.scheduleSingleCleanupAndDelete(single.id)).toBe('scheduled');
    try {
      await storage.upload(Buffer.from('late upload'), singleKey);
      await new DeferredVideoCleanup(new DeferredCleanupRepository(), storage).run();
      expect(await storage.isExist(singleKey)).toBe(false);
      // Another late PUT is also cleaned by the next pass.
      await storage.upload(Buffer.from('later upload'), singleKey);
      await prisma.pendingVideoCleanup.update({
        where: { sourceKey: singleKey },
        data: { nextCheckAt: new Date(0) },
      });
      await new DeferredVideoCleanup(new DeferredCleanupRepository(), storage).run();
      expect(await storage.isExist(singleKey)).toBe(false);
    } finally {
      await prisma.pendingVideoCleanup.deleteMany({ where: { sourceKey: singleKey } });
    }
    expect(await prisma.video.findUnique({ where: { id: video.id } })).toBeNull();
    await redis.delete(`multipart:aborted:${uploadId}`);
    await expect(useCase.execute(video.id, uploadId)).resolves.toMatchObject({
      alreadyAborted: true,
    });
    await repo.removeMultipartCleanup(first);
    const expiredId = await storage.createMultipartUpload(first, 'video/mp4');
    const expired = await prisma.video.create({
      data: { title: 'fixture expired', sourceKey: first },
    });
    await redis.hset('multipart:cleanup', first, { id: expired.id, key: first, expiresAt: 1 });
    await repo.putMultipartCleanup({ key: first, videoId: expired.id, expiresAt: new Date(1) });
    await redis.hdel('multipart:cleanup', first); // Redis loses its index; PostgreSQL still owns the cleanup intent.
    await useCase.cleanupExpired();
    expect(await storage.listMultipartUploadIds(first)).not.toContain(expiredId);
    expect(await prisma.video.findUnique({ where: { id: expired.id } })).toBeNull();
    expect(await storage.listMultipartUploadIds(other)).toEqual([otherUpload]);
  } finally {
    if (otherUpload) await storage.abortMultipartUpload(other, otherUpload);
    await redis.hdel('multipart:cleanup', first);
    await repo.removeMultipartCleanup(first);
    await prisma.video.deleteMany({ where: { sourceKey: first } });
    redisClient.close();
    await client.send(new DeleteBucketCommand({ Bucket: bucket }));
    client.destroy();
  }
});

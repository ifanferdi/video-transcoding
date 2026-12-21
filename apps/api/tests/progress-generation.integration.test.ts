import { expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { prisma } from '../src/infrastructure/database/prisma/prisma';
import VideoRepository from '../src/repositories/database/video-repository';
import RedisRepository from '../src/repositories/redis/redis-repository';
import config from '../src/config/config';

test.skipIf(!process.env.DATABASE_URL?.includes('/sse_generation_test'))('old generation cannot overwrite new progress in real PostgreSQL and Redis', async () => {
  const redis = new RedisClient(process.env.REDIS_URL!);
  await redis.connect();
  const video = await prisma.video.create({ data: { title: 'fixture', sourceKey: `fixture/${crypto.randomUUID()}` } });
  try {
    const dispatch = await prisma.transcodeDispatch.create({ data: { videoId: video.id, revision: 1 } });
    const repo = new VideoRepository();
    await prisma.video.update({ where: { id: video.id }, data: { status: 'queued' } });
    const firstAttempt = await repo.claimDispatch(video.id, dispatch.id, 1);
    expect(firstAttempt).toBe(1);
    expect(await repo.recordProgress(video.id, dispatch.id, 1, 1, 'processing', 10)).toBe(true);
    await prisma.transcodeDispatch.update({ where: { id: dispatch.id }, data: { revision: 2, attempt: 0, leaseUntil: null } });
    expect(await repo.recordProgress(video.id, dispatch.id, 1, 1, 'processing', 90)).toBe(false);
    await prisma.video.update({ where: { id: video.id }, data: { status: 'queued' } });
    expect(await repo.claimDispatch(video.id, dispatch.id, 2)).toBe(1);
    expect(await repo.recordProgress(video.id, dispatch.id, 2, 1, 'processing', 20)).toBe(true);
    const store = new RedisRepository(redis);
    const newer = JSON.stringify({ id: video.id, status: 'ready', percent: 100 });
    const older = JSON.stringify({ id: video.id, status: 'processing', percent: 90 });
    await store.publishProgressFenced(config.redis.progressActiveKey, config.redis.progressChannelPrefix, video.id, dispatch.id, 2, 1, 999999, newer, 60);
    await store.publishProgressFenced(config.redis.progressActiveKey, config.redis.progressChannelPrefix, video.id, dispatch.id, 1, 1, 9999999, older, 60);
    expect(JSON.parse((await redis.hget(config.redis.progressActiveKey, String(video.id)))!).status).toBe('ready');
    await redis.hdel(config.redis.progressActiveKey, String(video.id));
    await redis.hdel(`${config.redis.progressActiveKey}:sequence`, String(video.id));
    expect(await repo.recordProgress(video.id, dispatch.id, 2, 1, 'ready', 100, { id: video.id, status: 'ready' })).toBe(true);
    expect((await prisma.transcodeDispatch.findUniqueOrThrow({ where: { id: dispatch.id } })).leaseUntil).toBeNull();
    expect((await prisma.transcodeDispatch.findUniqueOrThrow({ where: { id: dispatch.id } })).deliveredAt).not.toBeNull();
    expect(await repo.claimDispatch(video.id, dispatch.id, 2)).toBe(0);
    expect(await repo.claimDispatch(video.id, dispatch.id, 1)).toBeNull();
    await prisma.video.update({ where: { id: video.id }, data: { title: 'edited metadata' } });
    expect(await repo.claimDispatch(video.id, dispatch.id, 2)).toBe(0);
    expect(await repo.recordProgress(video.id, dispatch.id, 2, 1, 'ready', 100, { id: video.id, status: 'ready' })).toBe(false);
    await prisma.video.update({ where: { id: video.id }, data: { status: 'processing' } });
    await prisma.transcodeDispatch.update({ where: { id: dispatch.id }, data: { leaseUntil: new Date(0) } });
    expect(await repo.claimDispatch(video.id, dispatch.id, 2)).toBe(2);
    expect(await repo.recordProgress(video.id, dispatch.id, 2, 1, 'processing', 90)).toBe(false);
    expect(await repo.recordProgress(video.id, dispatch.id, 2, 2, 'processing', 30)).toBe(true);
    expect(await repo.recordProgress(video.id, dispatch.id, 2, 2, 'failed', 0, { id: video.id, status: 'failed' })).toBe(true);
    expect((await prisma.transcodeDispatch.findUniqueOrThrow({ where: { id: dispatch.id } })).leaseUntil).toBeNull();
  } finally {
    await prisma.video.delete({ where: { id: video.id } });
    await redis.hdel(config.redis.progressActiveKey, String(video.id));
    await redis.hdel(`${config.redis.progressActiveKey}:sequence`, String(video.id));
    redis.close();
  }
});

test.skipIf(!process.env.DATABASE_URL?.includes('/sse_generation_test'))('lease expiry while blocked on row lock rejects stale progress', async () => {
  const video = await prisma.video.create({ data: { title: 'lease fixture', sourceKey: `fixture/${crypto.randomUUID()}`, status: 'queued' } });
  try {
    const dispatch = await prisma.transcodeDispatch.create({ data: { videoId: video.id } });
    const repo = new VideoRepository();
    const attempt = await repo.claimDispatch(video.id, dispatch.id, 1);
    expect(attempt).toBe(1);
    await prisma.transcodeDispatch.update({ where: { id: dispatch.id }, data: { leaseUntil: new Date(Date.now() + 1000) } });
    let locked!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const lock = prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM videos WHERE id = ${video.id} FOR UPDATE`;
      locked();
      await new Promise(resolve => setTimeout(resolve, 1500));
    });
    await ready;
    const write = repo.recordProgress(video.id, dispatch.id, 1, 1, 'processing', 99);
    await lock;
    expect(await write).toBe(false);
  } finally {
    await prisma.video.delete({ where: { id: video.id } });
  }
});

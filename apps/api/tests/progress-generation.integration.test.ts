import { expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { prisma } from '../src/infrastructure/database/prisma/prisma';
import VideoRepository from '../src/repositories/database/video-repository';
import RedisRepository from '../src/repositories/redis/redis-repository';
import { TerminalProgressDispatcher } from '../src/use-cases/transcode/terminal-progress-dispatcher';
import config from '../src/config/config';

test.skipIf(!process.env.DATABASE_URL?.includes('/sse_generation_test'))('old generation cannot overwrite new progress in real PostgreSQL and Redis', async () => {
  const redis = new RedisClient(process.env.REDIS_URL!);
  await redis.connect();
  const video = await prisma.video.create({ data: { title: 'fixture', sourceKey: `fixture/${crypto.randomUUID()}` } });
  try {
    const dispatch = await prisma.transcodeDispatch.create({ data: { videoId: video.id, revision: 1 } });
    const repo = new VideoRepository();
    expect(await repo.recordProgress(video.id, dispatch.id, 1, 'processing', 10)).toBe(true);
    await prisma.transcodeDispatch.update({ where: { id: dispatch.id }, data: { revision: 2 } });
    expect(await repo.recordProgress(video.id, dispatch.id, 1, 'processing', 90)).toBe(false);
    expect(await repo.recordProgress(video.id, dispatch.id, 2, 'processing', 20)).toBe(true);
    await new TerminalProgressDispatcher(new RedisRepository(redis)).flush();
    const snapshot = JSON.parse((await redis.hget(config.redis.progressActiveKey, String(video.id)))!);
    expect(snapshot.percent).toBe(20);
    const store = new RedisRepository(redis);
    const newer = JSON.stringify({ id: video.id, status: 'ready', percent: 100 });
    const older = JSON.stringify({ id: video.id, status: 'processing', percent: 90 });
    await store.publishProgressFenced(config.redis.progressActiveKey, config.redis.progressChannelPrefix, video.id, dispatch.id, 2, 999999, newer, 60);
    await store.publishProgressFenced(config.redis.progressActiveKey, config.redis.progressChannelPrefix, video.id, dispatch.id, 1, 9999999, older, 60);
    expect(JSON.parse((await redis.hget(config.redis.progressActiveKey, String(video.id)))!).status).toBe('ready');
    await redis.hdel(config.redis.progressActiveKey, String(video.id));
    await redis.hdel(`${config.redis.progressActiveKey}:sequence`, String(video.id));
    expect(await repo.recordProgress(video.id, dispatch.id, 2, 'ready', 100, { id: video.id, status: 'ready' })).toBe(true);
    const dispatcher = new TerminalProgressDispatcher(new RedisRepository(redis));
    await dispatcher.flush();
    await redis.hdel(config.redis.progressActiveKey, String(video.id));
    await dispatcher.reconcile();
    expect(JSON.parse((await redis.hget(config.redis.progressActiveKey, String(video.id)))!).status).toBe('ready');
  } finally {
    await prisma.terminalProgressOutbox.deleteMany({ where: { videoId: video.id } });
    await prisma.video.delete({ where: { id: video.id } });
    await redis.hdel(config.redis.progressActiveKey, String(video.id));
    await redis.hdel(`${config.redis.progressActiveKey}:sequence`, String(video.id));
    redis.close();
  }
});

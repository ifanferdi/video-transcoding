import { RedisClient } from 'bun';
import { expect, test } from 'bun:test';
import config from '../src/config/config';
import { prisma } from '../src/infrastructure/database/prisma/prisma';
import ProgressOutboxRepository from '../src/repositories/database/progress-outbox-repository';
import VideoRepository from '../src/repositories/database/video-repository';
import RedisRepository from '../src/repositories/redis/redis-repository';
import { ProgressOutboxDispatcher } from '../src/use-cases/transcode/progress-outbox-dispatcher';

const isolated =
  process.env.DATABASE_URL?.includes('/sse_generation_test') &&
  process.env.REDIS_URL?.endsWith('/14');

test.skipIf(!isolated)(
  'terminal progress delivery retries after a Redis failure and dispatcher restart',
  async () => {
    const { video, dispatch, redis, store, cleanup } = await fixture();
    try {
      const videos = new VideoRepository();
      await videos.recordProgress(video.id, dispatch.id, 1, 1, 'ready', 100, {
        id: video.id,
        status: 'ready',
      });

      const publish = store.publishProgressFenced.bind(store);
      let fail = true;
      store.publishProgressFenced = (async (...args: Parameters<typeof publish>) => {
        if (fail) {
          fail = false;
          throw new Error('fixture Redis failure');
        }
        return publish(...args);
      }) as typeof store.publishProgressFenced;
      const dispatcher = new ProgressOutboxDispatcher(store, new ProgressOutboxRepository());

      await dispatcher.flush();
      expect(await redis.hget(config.redis.progressActiveKey, String(video.id))).toBeNull();
      expect(await pendingEvents(video.id)).toBe(1);

      await new ProgressOutboxDispatcher(store, new ProgressOutboxRepository()).flush();
      expect(
        JSON.parse((await redis.hget(config.redis.progressActiveKey, String(video.id)))!).status,
      ).toBe('ready');
      expect(await pendingEvents(video.id)).toBe(0);
    } finally {
      await cleanup();
    }
  },
);

test.skipIf(!isolated)('progress remains durable until a dispatcher publishes it', async () => {
  const { video, dispatch, redis, cleanup } = await fixture();
  try {
    expect(
      await new VideoRepository().recordProgress(video.id, dispatch.id, 1, 1, 'processing', 42),
    ).toBe(true);
    expect(await pendingEvents(video.id)).toBe(1);
    expect(await redis.hget(config.redis.progressActiveKey, String(video.id))).toBeNull();

    await new ProgressOutboxDispatcher(
      new RedisRepository(redis),
      new ProgressOutboxRepository(),
    ).flush();

    expect(
      JSON.parse((await redis.hget(config.redis.progressActiveKey, String(video.id)))!).percent,
    ).toBe(42);
    expect(await pendingEvents(video.id)).toBe(0);
  } finally {
    await cleanup();
  }
});

test.skipIf(!isolated)(
  'an older attempt cannot replace progress published by a newer attempt',
  async () => {
    const { video, dispatch, redis, store, cleanup } = await fixture();
    try {
      const videos = new VideoRepository();
      expect(await videos.recordProgress(video.id, dispatch.id, 1, 1, 'processing', 80)).toBe(true);
      const older = (
        await prisma.$queryRaw<{ id: number; attempt: number; percent: number }[]>`
      SELECT id, attempt, percent FROM terminal_progress_outbox
      WHERE "videoId" = ${video.id} AND attempt = 1 ORDER BY id DESC LIMIT 1`
      )[0];
      await prisma.transcodeDispatch.update({
        where: { id: dispatch.id },
        data: { attempt: 2, leaseUntil: new Date(Date.now() + 60_000) },
      });
      expect(await videos.recordProgress(video.id, dispatch.id, 1, 2, 'processing', 20)).toBe(true);
      const newest = (
        await prisma.$queryRaw<{ id: number; attempt: number; percent: number }[]>`
      SELECT id, attempt, percent FROM terminal_progress_outbox
      WHERE "videoId" = ${video.id} AND attempt = 2 ORDER BY id DESC LIMIT 1`
      )[0];
      await store.publishProgressFenced(
        config.redis.progressActiveKey,
        config.redis.progressChannelPrefix,
        video.id,
        dispatch.id,
        1,
        newest.attempt,
        newest.id,
        JSON.stringify({ id: video.id, status: 'processing', percent: newest.percent }),
        config.redis.ttlSeconds,
      );
      await store.publishProgressFenced(
        config.redis.progressActiveKey,
        config.redis.progressChannelPrefix,
        video.id,
        dispatch.id,
        1,
        older.attempt,
        older.id,
        JSON.stringify({ id: video.id, status: 'processing', percent: older.percent }),
        config.redis.ttlSeconds,
      );

      await new ProgressOutboxDispatcher(store, new ProgressOutboxRepository()).flush();

      expect(
        JSON.parse((await redis.hget(config.redis.progressActiveKey, String(video.id)))!).percent,
      ).toBe(20);
    } finally {
      await cleanup();
    }
  },
);

test.skipIf(!isolated)('a delayed old dispatcher cannot overwrite a newer attempt', async () => {
  const { video, dispatch, redis, store, cleanup } = await fixture();
  const { promise: paused, resolve: entered } = Promise.withResolvers<void>();
  const { promise: gate, resolve: release } = Promise.withResolvers<void>();
  class PausedRepository extends ProgressOutboxRepository {
    override async dispatchIfCurrent(
      ...args: Parameters<ProgressOutboxRepository['dispatchIfCurrent']>
    ) {
      entered();
      await gate;
      return super.dispatchIfCurrent(...args);
    }
  }
  let oldFlush: Promise<void> | undefined;
  try {
    const videos = new VideoRepository();
    expect(await videos.recordProgress(video.id, dispatch.id, 1, 1, 'processing', 80)).toBe(true);
    oldFlush = new ProgressOutboxDispatcher(store, new PausedRepository()).flush();
    await paused;
    await prisma.transcodeDispatch.update({
      where: { id: dispatch.id },
      data: { attempt: 2, leaseUntil: new Date(Date.now() + 60_000) },
    });
    expect(await videos.recordProgress(video.id, dispatch.id, 1, 2, 'processing', 20)).toBe(true);
    await new ProgressOutboxDispatcher(store, new ProgressOutboxRepository()).flush();
    release();
    await oldFlush;
    const snapshot = JSON.parse(
      (await redis.hget(config.redis.progressActiveKey, String(video.id)))!,
    );
    expect(snapshot.attempt).toBe(2);
    expect(snapshot.percent).toBe(20);
  } finally {
    release();
    await oldFlush;
    await cleanup();
  }
});

test.skipIf(!isolated)('terminal snapshot is restored after Redis progress loss', async () => {
  const { video, dispatch, redis, store, cleanup } = await fixture();
  try {
    await new VideoRepository().recordProgress(video.id, dispatch.id, 1, 1, 'ready', 100, {
      id: video.id,
      status: 'ready',
    });
    const dispatcher = new ProgressOutboxDispatcher(store, new ProgressOutboxRepository());
    await dispatcher.flush();
    expect(
      JSON.parse((await redis.hget(config.redis.progressActiveKey, String(video.id)))!).status,
    ).toBe('ready');

    await redis.hdel(config.redis.progressActiveKey, String(video.id));
    await redis.hdel(`${config.redis.progressActiveKey}:sequence`, String(video.id));
    await dispatcher.flush();

    expect(
      JSON.parse((await redis.hget(config.redis.progressActiveKey, String(video.id)))!).status,
    ).toBe('ready');
  } finally {
    await cleanup();
  }
});

async function fixture() {
  const redis = new RedisClient(process.env.REDIS_URL!);
  await redis.connect();
  const video = await prisma.video.create({
    data: {
      title: 'progress outbox fixture',
      sourceKey: `fixture/${crypto.randomUUID()}`,
      status: 'queued',
    },
  });
  const dispatch = await prisma.transcodeDispatch.create({ data: { videoId: video.id } });
  const attempt = await new VideoRepository().claimDispatch(video.id, dispatch.id, 1);
  if (attempt !== 1) throw new Error(`Expected first dispatch attempt, got ${attempt}`);
  const store = new RedisRepository(redis);

  return {
    video,
    dispatch,
    redis,
    store,
    cleanup: async () => {
      await prisma.$executeRaw`DELETE FROM terminal_progress_outbox WHERE "videoId" = ${video.id}`;
      await prisma.video.deleteMany({ where: { id: video.id } });
      await redis.hdel(config.redis.progressActiveKey, String(video.id));
      await redis.hdel(`${config.redis.progressActiveKey}:sequence`, String(video.id));
      redis.close();
    },
  };
}

async function pendingEvents(videoId: number) {
  const [{ count }] = await prisma.$queryRaw<{ count: number }[]>`
    SELECT COUNT(*)::int AS count FROM terminal_progress_outbox
    WHERE "videoId" = ${videoId} AND "deliveredAt" IS NULL`;
  return count;
}

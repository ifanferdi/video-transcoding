import { expect, test } from 'bun:test';
import { prisma } from '../src/infrastructure/database/prisma/prisma';
import VideoRepository from '../src/repositories/database/video-repository';
import { TranscodeDispatcher } from '../src/use-cases/transcode/transcode-dispatcher';

test.skipIf(!process.env.DATABASE_URL?.includes('/durable_test'))('concurrent completion creates one durable intent and failed publishing is retried', async () => {
  const video = await prisma.video.create({ data: { title: 'fixture', sourceKey: `fixture/${crypto.randomUUID()}` } });
  try {
    const repo = new VideoRepository();
    const results = await Promise.all([repo.claimTranscode(video.id, 10, '360p'), repo.claimTranscode(video.id, 10, '360p')]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const intents = await prisma.transcodeDispatch.findMany({ where: { videoId: video.id } });
    expect(intents).toHaveLength(1);
    const calls: string[] = [];
    let fail = true;
    const queue = { publishJob: async (...args: any[]) => { calls.push(args[5]); if (fail) throw new Error('fixture offline'); } };
    const dispatcher = new TranscodeDispatcher(queue as any);
    await dispatcher.flush();
    expect((await prisma.transcodeDispatch.findUniqueOrThrow({ where: { videoId: video.id } })).deliveredAt).toBeNull();
    fail = false;
    await dispatcher.flush();
    expect((await prisma.transcodeDispatch.findUniqueOrThrow({ where: { videoId: video.id } })).deliveredAt).not.toBeNull();
    expect(calls).toEqual([`transcode-${intents[0].id}`, `transcode-${intents[0].id}`]);
  } finally {
    await prisma.video.delete({ where: { id: video.id } });
  }
});

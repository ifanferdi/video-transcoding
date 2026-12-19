import { expect, test } from 'bun:test';
import { prisma } from '../src/infrastructure/database/prisma/prisma';
import VideoRepository from '../src/repositories/database/video-repository';
import { TranscodeDispatcher } from '../src/use-cases/transcode/transcode-dispatcher';
import BullMqRepository from '../src/repositories/bullmq/bullmq-repository';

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
    const queue = { publishJob: async (...args: any[]) => { calls.push(args[5]); if (fail) throw new Error('fixture offline'); return { getState: async () => 'waiting' }; } };
    const dispatcher = new TranscodeDispatcher(queue as any);
    await dispatcher.flush();
    expect((await prisma.transcodeDispatch.findUniqueOrThrow({ where: { videoId: video.id } })).deliveredAt).toBeNull();
    fail = false;
    await dispatcher.flush();
    expect((await prisma.transcodeDispatch.findUniqueOrThrow({ where: { videoId: video.id } })).deliveredAt).not.toBeNull();
    expect(calls).toEqual([`transcode-${intents[0].id}-1`, `transcode-${intents[0].id}-1`]);
    await prisma.video.update({ where: { id: video.id }, data: { status: 'failed' } });
    expect(await repo.claimTranscode(video.id, 10, '360p')).toBe(true);
    expect(await repo.claimDispatch(video.id, intents[0].id, 1)).toBe(false);
    let retried = false;
    const retryQueue = { publishJob: async () => ({ getState: async () => 'failed', retry: async () => { retried = true; } }) };
    await new TranscodeDispatcher(retryQueue as any).flush();
    expect(retried).toBe(true);
  } finally {
    await prisma.video.delete({ where: { id: video.id } });
  }
});

test.skipIf(!process.env.DATABASE_URL?.includes('/durable_test'))('delete and completion cannot both claim the uploading record', async () => {
  const video = await prisma.video.create({ data: { title: 'fixture race', sourceKey: `fixture/${crypto.randomUUID()}` } });
  const repo = new VideoRepository();
  try {
    const [claimed, deleted] = await Promise.all([repo.claimTranscode(video.id, 10, '360p'), repo.destroyIfStatus(video.id, 'uploading')]);
    expect(Number(claimed) + Number(deleted)).toBe(1);
  } finally {
    await prisma.video.deleteMany({ where: { id: video.id } });
  }
});

test.skipIf(!process.env.DATABASE_URL?.includes('/durable_test'))('failed cleanup retains the video and retry deletes it', async () => {
  const video = await prisma.video.create({ data: { title: 'fixture cleanup', status: 'ready', sourceKey: `fixture/${crypto.randomUUID()}` } });
  const repo = new VideoRepository();
  try {
    await expect(repo.destroyAfterCleanup(video.id, async () => { throw new Error('storage offline'); })).rejects.toThrow('storage offline');
    expect(await prisma.video.findUnique({ where: { id: video.id } })).not.toBeNull();
    expect(await repo.destroyAfterCleanup(video.id, async () => {})).toBe(true);
    expect(await prisma.video.findUnique({ where: { id: video.id } })).toBeNull();
  } finally {
    await prisma.video.deleteMany({ where: { id: video.id } });
  }
});

test.skipIf(!process.env.DATABASE_URL?.includes('/durable_test'))('multipart completion lock prevents abort cleanup from running concurrently', async () => {
  const video = await prisma.video.create({ data: { title: 'fixture lock', sourceKey: `fixture/${crypto.randomUUID()}` } });
  const repo = new VideoRepository();
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const locked = new Promise<void>((resolve) => { entered = resolve; });
  let cleanupStarted = false;
  try {
    const completing = repo.withLockedVideo(video.id, async () => { entered(); await gate; });
    await locked;
    const aborting = repo.destroyAfterCleanup(video.id, async () => { cleanupStarted = true; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(cleanupStarted).toBe(false);
    release();
    await Promise.all([completing, aborting]);
    expect(cleanupStarted).toBe(true);
  } finally { release(); await prisma.video.deleteMany({ where: { id: video.id } }); }
});

test.skipIf(!process.env.DATABASE_URL?.includes('/durable_test') || !process.env.REDIS_URL?.endsWith('/14'))('two dispatchers publish one retained job to isolated Redis', async () => {
  const video = await prisma.video.create({ data: { title: 'fixture redis', sourceKey: `fixture/${crypto.randomUUID()}` } });
  const queue = new BullMqRepository();
  let jobId: string | undefined;
  try {
    await new VideoRepository().claimTranscode(video.id, 10, '360p');
    const intent = await prisma.transcodeDispatch.findUniqueOrThrow({ where: { videoId: video.id } });
    jobId = `transcode-${intent.id}-${intent.revision}`;
    await Promise.all([new TranscodeDispatcher(queue).flush(), new TranscodeDispatcher(queue).flush()]);
    const jobs = await queue.getQueue('transcode.jobs').getJobs(['waiting', 'active', 'delayed', 'completed', 'failed']);
    expect(jobs.filter((job) => job.id === jobId)).toHaveLength(1);
    expect((await prisma.transcodeDispatch.findUniqueOrThrow({ where: { videoId: video.id } })).deliveredAt).not.toBeNull();
    await (await queue.getQueue('transcode.jobs').getJob(jobId))!.remove();
    await new TranscodeDispatcher(queue).flush();
    expect(await queue.getQueue('transcode.jobs').getJob(jobId)).toBeDefined();
  } finally {
    if (jobId) await (await queue.getQueue('transcode.jobs').getJob(jobId))?.remove();
    await queue.close();
    await prisma.video.delete({ where: { id: video.id } });
  }
});

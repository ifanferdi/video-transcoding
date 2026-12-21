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
    expect(await repo.claimDispatch(video.id, intents[0].id, 1)).toBeNull();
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
    // Acknowledged queued jobs are reconciled at a lower cadence.
    await prisma.transcodeDispatch.update({ where: { id: intent.id }, data: { deliveredAt: new Date(Date.now() - 61000) } });
    await new TranscodeDispatcher(queue).flush();
    expect(await queue.getQueue('transcode.jobs').getJob(jobId)).toBeDefined();
  } finally {
    if (jobId) await (await queue.getQueue('transcode.jobs').getJob(jobId))?.remove();
    await queue.close();
    await prisma.video.delete({ where: { id: video.id } });
  }
});

test.skipIf(!process.env.DATABASE_URL?.includes('/durable_test'))('dispatcher skips healthy leases but recovers expired processing and stale queued jobs', async () => {
  const suffix = crypto.randomUUID();
  const videos = await Promise.all(['healthy', 'expired', 'queued'].map(title => prisma.video.create({ data: { title, sourceKey: `fixture/${suffix}/${title}` } })));
  const repo = new VideoRepository();
  const calls: number[] = [];
  try {
    for (const video of videos) await repo.claimTranscode(video.id, 10, '360p');
    const dispatches = await Promise.all(videos.map(video => prisma.transcodeDispatch.findUniqueOrThrow({ where: { videoId: video.id } })));
    await prisma.video.updateMany({ where: { id: { in: [videos[0].id, videos[1].id] } }, data: { status: 'processing' } });
    await prisma.transcodeDispatch.update({ where: { id: dispatches[0].id }, data: { leaseUntil: new Date(Date.now() + 60000) } });
    await prisma.transcodeDispatch.update({ where: { id: dispatches[1].id }, data: { leaseUntil: new Date(Date.now() - 60000) } });
    await prisma.transcodeDispatch.update({ where: { id: dispatches[2].id }, data: { deliveredAt: new Date(Date.now() - 61000) } });
    const queue = { publishJob: async (_name: string, payload: {id: number}) => { calls.push(payload.id); return { getState: async () => 'waiting' }; } };
    await new TranscodeDispatcher(queue as any).flush();
    expect(calls.sort()).toEqual([videos[1].id, videos[2].id].sort());
  } finally { await prisma.video.deleteMany({ where: { id: { in: videos.map(v => v.id) } } }); }
});

test.skipIf(!process.env.DATABASE_URL?.includes('/durable_test'))('newly queued dispatch is not delayed behind acknowledged backlog', async () => {
  const suffix = crypto.randomUUID();
  const prefix = `fixture/priority/${suffix}/`;
  try {
    const backlog = await prisma.video.createManyAndReturn({ data: Array.from({ length: 120 }, (_, i) => ({ title: `backlog ${i}`, sourceKey: `${prefix}${i}`, status: 'queued' as const })) });
    await prisma.transcodeDispatch.createMany({ data: backlog.map(v => ({ videoId: v.id, deliveredAt: new Date() })) });
    const next = await prisma.video.create({ data: { title: 'new', sourceKey: `${prefix}new` } });
    await new VideoRepository().claimTranscode(next.id, 10, '360p');
    const calls: number[] = [];
    const queue = { publishJob: async (_name: string, payload: {id: number}) => { calls.push(payload.id); return { getState: async () => 'waiting' }; } };
    await new TranscodeDispatcher(queue as any).flush();
    expect(calls).toContain(next.id);
    expect(calls.filter(id => backlog.some(v => v.id === id))).toHaveLength(0);
  } finally { await prisma.video.deleteMany({ where: { sourceKey: { startsWith: prefix } } }); }
});

test.skipIf(!process.env.DATABASE_URL?.includes('/durable_test'))('expired lease pagination preserves PostgreSQL microseconds across flushes', async () => {
  const prefix = `fixture/microseconds/${crypto.randomUUID()}/`;
  try {
    const videos = await prisma.video.createManyAndReturn({ data: Array.from({ length: 51 }, (_, i) => ({ title: `expired ${i}`, sourceKey: `${prefix}${i}`, status: 'processing' as const })) });
    await prisma.transcodeDispatch.createMany({ data: videos.map(v => ({ videoId: v.id })) });
    const ids = videos.map(v => v.id);
    await prisma.$executeRaw`UPDATE transcode_dispatches SET "leaseUntil" = date_trunc('second', statement_timestamp()) - interval '1 minute' + interval '123456 microseconds' WHERE "videoId" = ANY(${ids}::int[])`;
    const calls: number[] = [];
    const queue = { publishJob: async (_name: string, payload: { id: number }) => { calls.push(payload.id); return { getState: async () => 'waiting' }; } };
    const dispatcher = new TranscodeDispatcher(queue as any);
    await dispatcher.flush();
    expect(calls).toHaveLength(50);
    await dispatcher.flush();
    expect(new Set(calls).size).toBe(51);
  } finally { await prisma.video.deleteMany({ where: { sourceKey: { startsWith: prefix } } }); }
});

import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';
import { RedisClient } from 'bun';
import { expect, test } from 'bun:test';
import type { Job, Worker } from 'bullmq';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Repositories } from '../src/domain/repositories/repositories.interface';
import { prisma } from '../src/infrastructure/database/prisma/prisma';
import BullMqRepository from '../src/repositories/bullmq/bullmq-repository';
import VideoRepository from '../src/repositories/database/video-repository';
import RedisRepository from '../src/repositories/redis/redis-repository';
import TranscodeJobListener from '../src/use-cases/transcode/transcode-job-listener';
import DeleteVideo from '../src/use-cases/video/delete-video';

const needsFixture = !process.env.DATABASE_URL?.includes('/durable_test') ||
  !process.env.REDIS_URL?.endsWith('/14');

test.skipIf(needsFixture)('direct worker creates playable HLS and retries a corrupt source to failure', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'direct-worker-test-'));
  const queueName = `direct-worker-test-${crypto.randomUUID()}`;
  const queueRepository = new BullMqRepository();
  const queue = queueRepository.getQueue(queueName);
  const redisClient = new RedisClient(process.env.REDIS_URL!);
  const videoRepository = new VideoRepository();
  const objects = new Map<string, Buffer>();
  const ids: number[] = [];
  const storage = {
    isExist: async (key: string) => objects.has(key),
    downloadFile: async (key: string, destination: string) => {
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, objects.get(key)!);
    },
    upload: async (data: Buffer, key: string) => { objects.set(key, data); },
  };
  let worker: Worker | undefined;
  try {
    await redisClient.connect();
    const repositories = {
      videoRepository,
      tools: { storageRepository: storage, bullmqRepository: queueRepository, redisRepository: new RedisRepository(redisClient) },
    } as unknown as Repositories;
    const listener = new TranscodeJobListener(repositories);
    worker = queueRepository.subscribeJob(queueName, ({ data }) => listener.execute(data));

    const source = path.join(directory, 'source.mp4');
    execFileSync(ffmpegInstaller.path, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=24',
      '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
      '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-y', source,
    ]);
    const goodKey = `videos/source/${crypto.randomUUID()}.mp4`;
    const badKey = `videos/source/${crypto.randomUUID()}.mp4`;
    objects.set(goodKey, fs.readFileSync(source));
    objects.set(badKey, Buffer.from('not a video'));
    const good = await prisma.video.create({ data: { title: 'worker valid', sourceKey: goodKey, status: 'queued', duration: 1, maxQuality: '144p' } });
    ids.push(good.id);
    const bad = await prisma.video.create({ data: { title: 'worker corrupt', sourceKey: badKey, status: 'queued', duration: 1, maxQuality: '144p' } });
    ids.push(bad.id);

    const completed = Promise.withResolvers<void>();
    worker.on('completed', job => { if (job.data.id === good.id) completed.resolve(); });
    worker.on('failed', (job, error) => { if (job?.data.id === good.id) completed.reject(error); });
    await queue.add(queueName, { id: good.id }, { jobId: `transcode-video-${good.id}` });
    await completed.promise;
    const ready = await prisma.video.findUniqueOrThrow({ where: { id: good.id } });
    expect(ready.status).toBe('ready');
    expect(ready.hlsKey).toBeTruthy();
    const master = objects.get(ready.hlsKey!)?.toString();
    expect(master).toContain('#EXTM3U');
    const variant = master!.split('\n').find(line => line.endsWith('/playlist.m3u8'))!;
    expect(variant).toBeTruthy();
    const prefix = path.posix.dirname(ready.hlsKey!);
    const playlist = objects.get(`${prefix}/${variant}`)?.toString();
    expect(playlist).toContain('#EXTM3U');
    const segment = playlist!.split('\n').find(line => line.endsWith('.ts'))!;
    expect(segment).toBeTruthy();
    expect(objects.get(`${prefix}/${path.posix.dirname(variant)}/${segment}`)?.length).toBeGreaterThan(0);
    expect(objects.get(ready.thumbnailKey!)?.length).toBeGreaterThan(0);

    let failures = 0;
    const exhausted = Promise.withResolvers<void>();
    worker.on('failed', job => {
      if (job?.data.id === bad.id && ++failures === 3) exhausted.resolve();
    });
    const badJob = await queue.add(queueName, { id: bad.id }, {
      jobId: `transcode-video-${bad.id}`, attempts: 3, backoff: { type: 'fixed', delay: 50 },
    });
    await exhausted.promise;
    expect(failures).toBe(3);
    expect(await badJob.getState()).toBe('failed');
    const failed = await prisma.video.findUniqueOrThrow({ where: { id: bad.id } });
    expect(failed.status).toBe('failed');
    expect(failed.error).toBeTruthy();
  } finally {
    if (worker) await worker.close();
    for (const job of await queue.getJobs(['completed', 'failed', 'waiting', 'delayed'])) await job.remove();
    await queue.obliterate({ force: true });
    await queueRepository.close();
    redisClient.close();
    await prisma.video.deleteMany({ where: { id: { in: ids } } });
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 60_000);

test.skipIf(needsFixture)('a failed video with a delayed BullMQ retry cannot be deleted', async () => {
  const queueRepository = new BullMqRepository();
  const videoRepository = new VideoRepository();
  const video = await prisma.video.create({ data: {
    title: 'delayed retry', sourceKey: `videos/source/${crypto.randomUUID()}.mp4`, status: 'failed',
  } });
  const queue = queueRepository.getQueue('transcode.jobs');
  let job: Job | undefined;
  try {
    job = await queue.add('transcode.jobs', { id: video.id }, {
      jobId: `transcode-video-${video.id}`, delay: 60_000, attempts: 3,
    });
    expect(await job.getState()).toBe('delayed');
    const repositories = {
      videoRepository,
      tools: { bullmqRepository: queueRepository },
    } as unknown as Repositories;
    await expect(new DeleteVideo(repositories).execute(video.id)).rejects.toThrow('still retrying');
    expect(await prisma.video.findUnique({ where: { id: video.id } })).not.toBeNull();
    expect(await job.getState()).toBe('delayed');
  } finally {
    if (job) await job.remove();
    await prisma.video.deleteMany({ where: { id: video.id } });
    await queueRepository.close();
  }
}, 30_000);

test.skipIf(needsFixture)('terminal failure marks processing failed without overwriting ready', async () => {
  const repository = new VideoRepository();
  const ids: number[] = [];
  try {
    const ready = await prisma.video.create({ data: {
      title: 'ready before terminal event', sourceKey: `videos/source/${crypto.randomUUID()}.mp4`,
      status: 'ready', hlsKey: 'fixture/master.m3u8',
    } });
    ids.push(ready.id);
    const processing = await prisma.video.create({ data: {
      title: 'processing before terminal event', sourceKey: `videos/source/${crypto.randomUUID()}.mp4`,
      status: 'processing',
    } });
    ids.push(processing.id);
    expect(await repository.markProcessingFailed(ready.id, 'stalled')).toBe(false);
    expect(await repository.markProcessingFailed(processing.id, 'stalled')).toBe(true);
    expect(await prisma.video.findUniqueOrThrow({ where: { id: ready.id } })).toMatchObject({
      status: 'ready', hlsKey: 'fixture/master.m3u8', error: null,
    });
    expect(await prisma.video.findUniqueOrThrow({ where: { id: processing.id } })).toMatchObject({
      status: 'failed', error: 'stalled',
    });
  } finally {
    await prisma.video.deleteMany({ where: { id: { in: ids } } });
  }
});

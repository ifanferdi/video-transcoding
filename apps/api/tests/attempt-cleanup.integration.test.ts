import { test, expect } from 'bun:test';
import { prisma } from '@/infrastructure/database/prisma/prisma';
import { DeferredAttemptCleanup } from '@/use-cases/delete/deferred-attempt-cleanup';

(process.env.ATTEMPT_CLEANUP_TEST === '1' ? test : test.skip)('cleanup preserves referenced output and retries stale attempt output', async () => {
  const video = await prisma.video.create({data: {title: 'fixture', sourceKey: 'source/fixture', status: 'ready', hlsKey: 'out/ready/master.m3u8'}});
  await prisma.$executeRaw`INSERT INTO attempt_cleanup_intents (prefix, "videoId", "dispatchId", revision, attempt) VALUES ('out/ready', ${video.id}, 10001, 1, 1), ('out/stale', ${video.id}, 10002, 1, 1)`;
  const deleted: string[] = [];
  const cleanup = new DeferredAttemptCleanup({deletePrefix: async (prefix: string) => { deleted.push(prefix); return 1; }} as any);
  await cleanup.run();
  expect(deleted).toEqual(['out/stale/']);
  const rows = await prisma.$queryRaw<{prefix: string; checks: number}[]>`SELECT prefix, checks FROM attempt_cleanup_intents ORDER BY prefix`;
  expect(rows).toEqual([{prefix: 'out/stale', checks: 1}]);
  await cleanup.run();
  expect(deleted).toEqual(['out/stale/']);
});

(process.env.ATTEMPT_CLEANUP_TEST === '1' ? test : test.skip)('failed storage is retried and concurrent reconcilers do not overlap', async () => {
  const prefix = `out/failure-${Date.now()}`;
  await prisma.$executeRaw`INSERT INTO attempt_cleanup_intents (prefix, "videoId", "dispatchId", revision, attempt) VALUES (${prefix}, 999999, 999999, 1, 1)`;
  let calls = 0;
  let reject = true;
  const storage = {deletePrefix: async (key: string) => { if (key !== `${prefix}/`) return 0; calls++; await Bun.sleep(30); if (reject) throw new Error('fixture storage unavailable'); return 1; }} as any;
  await Promise.all([new DeferredAttemptCleanup(storage).run(), new DeferredAttemptCleanup(storage).run()]);
  expect(calls).toBe(1);
  reject = false;
  await new DeferredAttemptCleanup(storage).run();
  expect(calls).toBe(2);
  const [{checks}] = await prisma.$queryRaw<{checks: number}[]>`SELECT checks FROM attempt_cleanup_intents WHERE prefix = ${prefix}`;
  expect(checks).toBe(1);
});

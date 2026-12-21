import type {
  AttemptCleanupIntent,
  DeferredAttemptCleanupRepository,
  DeferredVideoCleanupRepository,
} from '@/domain/repositories/deferred-cleanup.interface';
import { prisma } from '@/infrastructure/database/prisma/prisma';

export default class DeferredCleanupRepository
  implements DeferredAttemptCleanupRepository, DeferredVideoCleanupRepository
{
  listDueAttempts(cursor: string) {
    return prisma.$queryRaw<
      AttemptCleanupIntent[]
    >`SELECT prefix, "videoId", "dispatchId", revision, attempt FROM attempt_cleanup_intents WHERE prefix > ${cursor} AND "nextCheckAt" <= clock_timestamp() ORDER BY prefix LIMIT 100`;
  }

  async cleanAttempt(
    intent: AttemptCleanupIntent,
    deletePrefix: (prefix: string) => Promise<unknown>,
  ) {
    await prisma.$transaction(
      async (tx) => {
        const [{ locked }] = await tx.$queryRaw<
          { locked: boolean }[]
        >`SELECT pg_try_advisory_xact_lock(hashtextextended(${intent.prefix}, 0)) AS locked`;
        if (!locked) return;
        const due = await tx.$queryRaw<
          { prefix: string }[]
        >`SELECT prefix FROM attempt_cleanup_intents WHERE prefix = ${intent.prefix} AND "nextCheckAt" <= clock_timestamp()`;
        if (!due.length) return;
        await tx.$queryRaw`SELECT id FROM videos WHERE id = ${intent.videoId} FOR UPDATE`;
        const video = await tx.video.findUnique({ where: { id: intent.videoId } });
        if (
          video?.hlsKey?.startsWith(`${intent.prefix}/`) ||
          video?.thumbnailKey?.startsWith(`${intent.prefix}/`)
        ) {
          if (video.status === 'ready' && video.hlsKey?.startsWith(`${intent.prefix}/`))
            await tx.$executeRaw`DELETE FROM attempt_cleanup_intents WHERE prefix = ${intent.prefix}`;
          return;
        }
        const dispatch = await tx.transcodeDispatch.findUnique({
          where: { id: intent.dispatchId },
        });
        const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
        if (
          dispatch &&
          dispatch.revision === intent.revision &&
          dispatch.attempt === intent.attempt &&
          dispatch.leaseUntil &&
          dispatch.leaseUntil > now
        )
          return;
        await deletePrefix(`${intent.prefix}/`);
        await tx.$executeRaw`UPDATE attempt_cleanup_intents SET checks = checks + 1, "nextCheckAt" = clock_timestamp() + make_interval(hours => LEAST(24, power(2, LEAST(checks, 5))::integer)) WHERE prefix = ${intent.prefix}`;
      },
      { timeout: 120000 },
    );
  }

  listDueVideos(cursor?: string) {
    return prisma.pendingVideoCleanup.findMany({
      take: 100,
      orderBy: { sourceKey: 'asc' },
      where: { nextCheckAt: { lte: new Date() }, ...(cursor ? { sourceKey: { gt: cursor } } : {}) },
    });
  }

  rescheduleVideo(sourceKey: string, nextCheckAt: Date) {
    return prisma.pendingVideoCleanup.updateMany({
      where: { sourceKey },
      data: { checks: { increment: 1 }, nextCheckAt },
    });
  }
}

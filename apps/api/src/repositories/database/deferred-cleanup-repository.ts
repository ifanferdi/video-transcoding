import type { DeferredVideoCleanupRepository } from '@/domain/repositories/deferred-cleanup.interface';
import { prisma } from '@/infrastructure/database/prisma/prisma';

export default class DeferredCleanupRepository implements DeferredVideoCleanupRepository {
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

import { prisma } from '@/infrastructure/database/prisma/prisma';
import S3StorageRepository from '@/repositories/filesystem/s3-storage-repository';
import { deleteVideoObjects } from './delete-video-job-listener';

/** Keep reconciling because a previously issued PUT may finish after deletion. */
export class DeferredVideoCleanup {
  constructor(private readonly storage = new S3StorageRepository()) {}

  async run() {
    let cursor: string | undefined;
    do {
      const rows = await prisma.pendingVideoCleanup.findMany({ take: 100, orderBy: { sourceKey: 'asc' }, where: { nextCheckAt: { lte: new Date() }, ...(cursor ? { sourceKey: { gt: cursor } } : {}) } });
      if (!rows.length) break;
      for (const row of rows) {
        try {
          await deleteVideoObjects(this.storage, { id: 0, sourceKey: row.sourceKey });
          const hours = Math.min(24, 2 ** Math.min(row.checks, 5));
          await prisma.pendingVideoCleanup.updateMany({ where: { sourceKey: row.sourceKey }, data: { checks: { increment: 1 }, nextCheckAt: new Date(Date.now() + hours * 3600000) } });
        }
        catch (error) { console.error('Deferred video cleanup failed; will retry', error); }
      }
      cursor = rows[rows.length - 1].sourceKey;
      if (rows.length < 100) break;
    } while (true);
  }
}

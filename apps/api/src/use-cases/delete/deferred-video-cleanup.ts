import { prisma } from '@/infrastructure/database/prisma/prisma';
import S3StorageRepository from '@/repositories/filesystem/s3-storage-repository';
import { deleteVideoObjects } from './delete-video-job-listener';

/** Keep reconciling because a previously issued PUT may finish after deletion. */
export class DeferredVideoCleanup {
  constructor(private readonly storage = new S3StorageRepository()) {}

  async run() {
    let cursor: string | undefined;
    do {
      const rows = await prisma.pendingVideoCleanup.findMany({ take: 100, orderBy: { sourceKey: 'asc' }, ...(cursor ? { where: { sourceKey: { gt: cursor } } } : {}) });
      if (!rows.length) break;
      for (const row of rows) {
        try { await deleteVideoObjects(this.storage, { id: 0, sourceKey: row.sourceKey }); }
        catch (error) { console.error('Deferred video cleanup failed; will retry', error); }
      }
      cursor = rows[rows.length - 1].sourceKey;
      if (rows.length < 100) break;
    } while (true);
  }
}

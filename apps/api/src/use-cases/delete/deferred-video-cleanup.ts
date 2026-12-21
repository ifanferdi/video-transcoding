import type {
  CleanupStorage,
  DeferredVideoCleanupRepository,
} from '@/domain/repositories/deferred-cleanup.interface';
import { deleteVideoObjects } from './delete-video-job-listener';

/** Keep reconciling because a previously issued PUT may finish after deletion. */
export class DeferredVideoCleanup {
  constructor(
    private readonly repository: DeferredVideoCleanupRepository,
    private readonly storage: CleanupStorage,
  ) {}

  async run() {
    let cursor: string | undefined;
    do {
      const rows = await this.repository.listDueVideos(cursor);
      if (!rows.length) break;
      for (const row of rows) {
        try {
          await deleteVideoObjects(this.storage, { id: 0, sourceKey: row.sourceKey });
          const hours = Math.min(24, 2 ** Math.min(row.checks, 5));
          await this.repository.rescheduleVideo(
            row.sourceKey,
            new Date(Date.now() + hours * 3600000),
          );
        } catch (error) {
          console.error('Deferred video cleanup failed; will retry', error);
        }
      }
      cursor = rows[rows.length - 1].sourceKey;
      if (rows.length < 100) break;
    } while (true);
  }
}

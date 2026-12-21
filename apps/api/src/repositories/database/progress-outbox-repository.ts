import type { ProgressEvent } from '@/domain/entities/models/video';
import { TrancodingStatus } from '@/domain/entities/types/transcode.types';
import type {
  ProgressOutboxItem,
  ProgressOutboxRepository,
} from '@/domain/repositories/progress-outbox.interface';
import { VideoStatus } from '@/infrastructure/database/prisma/generated/enums';
import { prisma } from '@/infrastructure/database/prisma/prisma';

export default class PrismaProgressOutboxRepository implements ProgressOutboxRepository {
  constructor(private readonly db = prisma) {}

  pendingPage(cursor: number) {
    return this.db.$queryRaw<ProgressOutboxItem[]>`
      SELECT id, "videoId", "dispatchId", revision, attempt, percent, status, "videoUpdatedAt"
      FROM terminal_progress_outbox WHERE "deliveredAt" IS NULL AND id > ${cursor}
      ORDER BY id LIMIT 50`;
  }

  terminalPage(cursor: number) {
    return this.db.$queryRaw<ProgressOutboxItem[]>`
      SELECT o.id, o."videoId", o."dispatchId", o.revision, o.attempt, o.percent, o.status, o."videoUpdatedAt"
      FROM terminal_progress_outbox o
      JOIN videos v ON v.id = o."videoId"
      JOIN transcode_dispatches d ON d.id = o."dispatchId" AND d."videoId" = v.id
      WHERE o."deliveredAt" IS NOT NULL AND o.id > ${cursor}
        AND o.status IN ('ready', 'failed') AND v.status::text = o.status
        AND d.revision = o.revision AND d.attempt = o.attempt
        AND NOT EXISTS (SELECT 1 FROM terminal_progress_outbox newer
          WHERE newer."videoId" = o."videoId" AND newer.id > o.id)
      ORDER BY o.id LIMIT 50`;
  }

  async dispatchIfCurrent(
    item: ProgressOutboxItem,
    publish: (event: ProgressEvent) => Promise<void>,
  ) {
    await this.db.$transaction(
      async (tx) => {
        const videos = await tx.$queryRaw<{ status: string; thumbnailKey: string | null }[]>`
        SELECT status::text, "thumbnailKey" FROM videos WHERE id = ${item.videoId} FOR UPDATE`;
        const dispatch = await tx.transcodeDispatch.findUnique({ where: { id: item.dispatchId } });
        const video = videos[0];
        const newerDelivered = await tx.$queryRaw<{ id: number }[]>`
        SELECT id FROM terminal_progress_outbox
        WHERE "videoId" = ${item.videoId} AND id > ${item.id} AND "deliveredAt" IS NOT NULL LIMIT 1`;
        const terminal =
          item.status === TrancodingStatus.READY || item.status === TrancodingStatus.FAILED;
        if (
          !newerDelivered.length &&
          video &&
          dispatch &&
          dispatch.videoId === item.videoId &&
          dispatch.revision === item.revision &&
          dispatch.attempt === item.attempt &&
          (terminal ? video.status === item.status : video.status === VideoStatus.processing)
        ) {
          await publish({
            id: item.videoId,
            status: item.status,
            percent: item.percent,
            updatedAt: item.videoUpdatedAt,
            dispatchId: item.dispatchId,
            revision: item.revision,
            attempt: item.attempt,
            sequence: item.id,
            ...(video.thumbnailKey ? { isThumbnailReady: true } : {}),
          });
        }
        await tx.$executeRaw`UPDATE terminal_progress_outbox SET "deliveredAt" = COALESCE("deliveredAt", clock_timestamp()) WHERE id = ${item.id}`;
      },
      { timeout: 30000 },
    );
  }

  async prune() {
    await this.db.$executeRaw`
      DELETE FROM terminal_progress_outbox WHERE id IN (
        SELECT o.id FROM terminal_progress_outbox o
        WHERE o."deliveredAt" IS NOT NULL
          AND (NOT EXISTS (SELECT 1 FROM videos v WHERE v.id = o."videoId") OR EXISTS (
            SELECT 1 FROM terminal_progress_outbox newer
            WHERE newer."videoId" = o."videoId" AND newer.id > o.id AND newer."deliveredAt" IS NOT NULL
          ))
        ORDER BY o.id LIMIT 500
      )`;
  }
}

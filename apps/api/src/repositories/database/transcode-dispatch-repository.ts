import type {
  DispatchCandidate,
  ExpiredDispatchCandidate,
  QueuedDispatchCandidate,
  TranscodeDispatchRepository,
} from '@/domain/repositories/transcode-dispatch.interface';
import { prisma } from '@/infrastructure/database/prisma/prisma';

export default class PrismaTranscodeDispatchRepository implements TranscodeDispatchRepository {
  constructor(private readonly db = prisma) {}

  pendingPage(cursor: number) {
    return this.db.$queryRaw<DispatchCandidate[]>`
      SELECT d.* FROM transcode_dispatches d JOIN videos v ON v.id = d."videoId"
      WHERE d."deliveredAt" IS NULL AND d.id > ${cursor} AND v.status = 'queued'
      ORDER BY d.id LIMIT 50`;
  }

  queuedPage(cursor: number) {
    return this.db.$queryRaw<QueuedDispatchCandidate[]>`
      SELECT d.*, v.id AS "cursorVideoId",
        (d."deliveredAt" IS NOT NULL AND d."deliveredAt" <= statement_timestamp() - interval '60 seconds') AS due
      FROM videos v JOIN transcode_dispatches d ON v.id = d."videoId"
      WHERE v.status = 'queued' AND v.id > ${cursor}
      ORDER BY v.id LIMIT 50`;
  }

  expiredPage(leaseCursor: string, cursor: number) {
    return this.db.$queryRaw<ExpiredDispatchCandidate[]>`
      SELECT d.*, to_char(d."leaseUntil" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorLease"
      FROM transcode_dispatches d JOIN videos v ON v.id = d."videoId"
      WHERE d."leaseUntil" <= statement_timestamp()
        AND (d."leaseUntil", d.id) > (${leaseCursor}::timestamptz, ${cursor})
        AND v.status = 'processing' ORDER BY d."leaseUntil", d.id LIMIT 50`;
  }

  async dispatchIfCurrent(item: DispatchCandidate, publish: () => Promise<void>) {
    await this.db.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<
          { status: string }[]
        >`SELECT status FROM videos WHERE id = ${item.videoId} FOR UPDATE`;
        const [{ db_now }] = await tx.$queryRaw<
          { db_now: Date }[]
        >`SELECT clock_timestamp() AS db_now`;
        if (!['queued', 'processing'].includes(rows[0]?.status ?? '')) return;
        const current = await tx.transcodeDispatch.findUnique({ where: { id: item.id } });
        if (!current || current.revision !== item.revision) return;
        if (
          rows[0]?.status === 'processing' &&
          (!current.leaseUntil || current.leaseUntil > db_now)
        )
          return;
        await publish();
        await tx.$executeRaw`UPDATE transcode_dispatches SET "deliveredAt" = clock_timestamp() WHERE id = ${item.id} AND revision = ${item.revision}`;
      },
      { timeout: 30000 },
    );
  }
}

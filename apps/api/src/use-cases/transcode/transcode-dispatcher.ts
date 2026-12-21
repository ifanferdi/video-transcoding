import { prisma } from '@/infrastructure/database/prisma/prisma';
import BullMqRepository from '@/repositories/bullmq/bullmq-repository';
import type { TranscodeDispatch } from '@/infrastructure/database/prisma/generated/client';
type QueuedCandidate = TranscodeDispatch & { cursorVideoId: number; due: boolean };
type ExpiredCandidate = TranscodeDispatch & { cursorLease: string };

/** A durable DB intent and retained BullMQ job ID make ambiguous publishes repeatable. */
export class TranscodeDispatcher {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private queuedCursor = 0;
  private pendingCursor = 0;
  private expiredCursor = 0;
  private expiredLeaseCursor = '1970-01-01T00:00:00.000000Z';
  constructor(private readonly queue: BullMqRepository, private readonly db = prisma) {}

  async flush() {
    // Recheck acknowledged queued jobs at a slower cadence to recover Redis loss.
    // Database time avoids clock skew when identifying expired leases.
    const pendingPage = () => this.db.$queryRaw<TranscodeDispatch[]>`
      SELECT d.* FROM transcode_dispatches d JOIN videos v ON v.id = d."videoId"
      WHERE d."deliveredAt" IS NULL AND d.id > ${this.pendingCursor} AND v.status = 'queued'
      ORDER BY d.id LIMIT 50`;
    const queuedPage = () => this.db.$queryRaw<QueuedCandidate[]>`
      SELECT d.*, v.id AS "cursorVideoId",
        (d."deliveredAt" IS NOT NULL AND d."deliveredAt" <= statement_timestamp() - interval '60 seconds') AS due
      FROM videos v JOIN transcode_dispatches d ON v.id = d."videoId"
      WHERE v.status = 'queued' AND v.id > ${this.queuedCursor}
      ORDER BY v.id LIMIT 50`;
    const expiredPage = () => this.db.$queryRaw<ExpiredCandidate[]>`
      SELECT d.*, to_char(d."leaseUntil" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorLease"
      FROM transcode_dispatches d JOIN videos v ON v.id = d."videoId"
      WHERE d."leaseUntil" <= statement_timestamp()
        AND (d."leaseUntil", d.id) > (${this.expiredLeaseCursor}::timestamptz, ${this.expiredCursor})
        AND v.status = 'processing' ORDER BY d."leaseUntil", d.id LIMIT 50`;
    let pending = await pendingPage();
    if (!pending.length && this.pendingCursor) { this.pendingCursor = 0; pending = await pendingPage(); }
    let queued = await queuedPage();
    if (!queued.length && this.queuedCursor) { this.queuedCursor = 0; queued = await queuedPage(); }
    let expired = await expiredPage();
    if (!expired.length && this.expiredCursor) { this.expiredCursor = 0; this.expiredLeaseCursor = '1970-01-01T00:00:00.000000Z'; expired = await expiredPage(); }
    for (const { item, kind } of [...pending.map(item => ({ item, kind: 'pending' as const })), ...queued.map(item => ({ item, kind: 'queued' as const })), ...expired.map(item => ({ item, kind: 'expired' as const }))]) {
      if (kind === 'pending') this.pendingCursor = item.id;
      else if (kind === 'queued') {
        const candidate = item as QueuedCandidate;
        this.queuedCursor = candidate.cursorVideoId;
        if (!candidate.due) continue;
      } else {
        this.expiredCursor = item.id;
        this.expiredLeaseCursor = (item as ExpiredCandidate).cursorLease;
      }
      try {
        await this.db.$transaction(async (tx) => {
          const rows = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM videos WHERE id = ${item.videoId} FOR UPDATE`;
          const [{ db_now }] = await tx.$queryRaw<{ db_now: Date }[]>`SELECT clock_timestamp() AS db_now`;
          if (!['queued', 'processing'].includes(rows[0]?.status ?? '')) return;
          const current = await tx.transcodeDispatch.findUnique({ where: { id: item.id } });
          if (!current || current.revision !== item.revision) return;
          if (rows[0]?.status === 'processing' && (!current.leaseUntil || current.leaseUntil > db_now)) return;
          const job = await this.queue.publishJob('transcode.jobs', { id: item.videoId, dispatchId: item.id, revision: item.revision }, 0, false, false, `transcode-${item.id}-${item.revision}`);
          const state = await job.getState();
          if (state === 'failed') await job.retry();
          if (state === 'completed') throw new Error('Completed job conflicts with pending dispatch.');
          await tx.$executeRaw`UPDATE transcode_dispatches SET "deliveredAt" = clock_timestamp() WHERE id = ${item.id} AND revision = ${item.revision}`;
        }, { timeout: 30000 });
      } catch (error) {
        console.error('Unable to dispatch transcode job; will retry', error);
      }
    }
  }

  start() {
    const schedule = () => {
      if (this.running) return;
      this.running = this.flush().catch((error) => console.error('Unable to load transcode outbox', error)).finally(() => { this.running = undefined; });
    };
    schedule();
    this.timer = setInterval(schedule, 5000);
  }

  async stop() { if (this.timer) clearInterval(this.timer); await this.running; }
}

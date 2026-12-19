import { prisma } from '@/infrastructure/database/prisma/prisma';
import BullMqRepository from '@/repositories/bullmq/bullmq-repository';

/** A durable DB intent and retained BullMQ job ID make ambiguous publishes repeatable. */
export class TranscodeDispatcher {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  constructor(private readonly queue: BullMqRepository, private readonly db = prisma) {}

  async flush() {
    // Reconcile queued videos even after acknowledgement: Redis can lose acknowledged jobs.
    let cursor: number | undefined;
    for (;;) {
      const pending = await this.db.transcodeDispatch.findMany({ where: { ...(cursor ? { id: { gt: cursor } } : {}), OR: [{ deliveredAt: null }, { video: { status: 'queued' } }] }, orderBy: { id: 'asc' }, take: 100 });
      if (!pending.length) break;
      for (const item of pending) {
      try {
        await this.db.$transaction(async (tx) => {
          const rows = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM videos WHERE id = ${item.videoId} FOR UPDATE`;
          if (rows[0]?.status !== 'queued') return;
          const current = await tx.transcodeDispatch.findUnique({ where: { id: item.id } });
          if (!current || current.revision !== item.revision) return;
          const job = await this.queue.publishJob('transcode.jobs', { id: item.videoId, dispatchId: item.id, revision: item.revision }, 0, false, false, `transcode-${item.id}-${item.revision}`);
          const state = await job.getState();
          if (state === 'failed') await job.retry();
          if (state === 'completed') throw new Error('Completed job conflicts with pending dispatch.');
          await tx.transcodeDispatch.updateMany({ where: { id: item.id, revision: item.revision, deliveredAt: null }, data: { deliveredAt: new Date() } });
        }, { timeout: 30000 });
      } catch (error) {
        console.error('Unable to dispatch transcode job; will retry', error);
      }
      }
      cursor = pending[pending.length - 1].id;
      if (pending.length < 100) break;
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

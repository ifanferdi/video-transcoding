import { prisma } from '@/infrastructure/database/prisma/prisma';
import BullMqRepository from '@/repositories/bullmq/bullmq-repository';

/** A durable DB intent and retained BullMQ job ID make ambiguous publishes repeatable. */
export class TranscodeDispatcher {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  constructor(private readonly queue: BullMqRepository, private readonly db = prisma) {}

  async flush() {
    const pending = await this.db.transcodeDispatch.findMany({ where: { deliveredAt: null }, take: 100 });
    for (const item of pending) {
      try {
        const job = await this.queue.publishJob('transcode.jobs', { id: item.videoId }, 0, false, false, `transcode-${item.id}`);
        const state = await job.getState();
        if (state === 'failed') await job.retry();
        if (state === 'completed') throw new Error('Completed job conflicts with pending dispatch.');
        await this.db.transcodeDispatch.updateMany({ where: { id: item.id, revision: item.revision, deliveredAt: null }, data: { deliveredAt: new Date() } });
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

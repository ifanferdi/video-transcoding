import type {
  ExpiredDispatchCandidate,
  QueuedDispatchCandidate,
  TranscodeDispatchQueue,
  TranscodeDispatchRepository,
} from '@/domain/repositories/transcode-dispatch.interface';

/** A durable DB intent and retained BullMQ job ID make ambiguous publishes repeatable. */
export class TranscodeDispatcher {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private queuedCursor = 0;
  private pendingCursor = 0;
  private expiredCursor = 0;
  private expiredLeaseCursor = '1970-01-01T00:00:00.000000Z';
  constructor(
    private readonly queue: TranscodeDispatchQueue,
    private readonly repository: TranscodeDispatchRepository,
  ) {}

  async flush() {
    // Recheck acknowledged queued jobs at a slower cadence to recover Redis loss.
    // Database time avoids clock skew when identifying expired leases.
    const pendingPage = () => this.repository.pendingPage(this.pendingCursor);
    const queuedPage = () => this.repository.queuedPage(this.queuedCursor);
    const expiredPage = () =>
      this.repository.expiredPage(this.expiredLeaseCursor, this.expiredCursor);
    let pending = await pendingPage();
    if (!pending.length && this.pendingCursor) {
      this.pendingCursor = 0;
      pending = await pendingPage();
    }
    let queued = await queuedPage();
    if (!queued.length && this.queuedCursor) {
      this.queuedCursor = 0;
      queued = await queuedPage();
    }
    let expired = await expiredPage();
    if (!expired.length && this.expiredCursor) {
      this.expiredCursor = 0;
      this.expiredLeaseCursor = '1970-01-01T00:00:00.000000Z';
      expired = await expiredPage();
    }
    for (const { item, kind } of [
      ...pending.map((item) => ({ item, kind: 'pending' as const })),
      ...queued.map((item) => ({ item, kind: 'queued' as const })),
      ...expired.map((item) => ({ item, kind: 'expired' as const })),
    ]) {
      if (kind === 'pending') this.pendingCursor = item.id;
      else if (kind === 'queued') {
        const candidate = item as QueuedDispatchCandidate;
        this.queuedCursor = candidate.cursorVideoId;
        if (!candidate.due) continue;
      } else {
        this.expiredCursor = item.id;
        this.expiredLeaseCursor = (item as ExpiredDispatchCandidate).cursorLease;
      }
      try {
        await this.repository.dispatchIfCurrent(item, async () => {
          const job = await this.queue.publishJob(
            'transcode.jobs',
            { id: item.videoId, dispatchId: item.id, revision: item.revision },
            0,
            false,
            false,
            `transcode-${item.id}-${item.revision}`,
          );
          const state = await job.getState();
          if (state === 'failed') await job.retry();
          if (state === 'completed')
            throw new Error('Completed job conflicts with pending dispatch.');
        });
      } catch (error) {
        console.error('Unable to dispatch transcode job; will retry', error);
      }
    }
  }

  start() {
    const schedule = () => {
      if (this.running) return;
      this.running = this.flush()
        .catch((error) => console.error('Unable to load transcode outbox', error))
        .finally(() => {
          this.running = undefined;
        });
    };
    schedule();
    this.timer = setInterval(schedule, 5000);
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }
}

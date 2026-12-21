import config from '@/config/config';
import type {
  ProgressOutboxRepository,
  ProgressPublisher,
} from '@/domain/repositories/progress-outbox.interface';

export class ProgressOutboxDispatcher {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private pendingCursor = 0;
  private terminalCursor = 0;

  constructor(
    private readonly publisher: ProgressPublisher,
    private readonly repository: ProgressOutboxRepository,
  ) {}

  async flush() {
    let pending = await this.repository.pendingPage(this.pendingCursor);
    if (!pending.length && this.pendingCursor) {
      this.pendingCursor = 0;
      pending = await this.repository.pendingPage(0);
    }
    let terminal = await this.repository.terminalPage(this.terminalCursor);
    if (!terminal.length && this.terminalCursor) {
      this.terminalCursor = 0;
      terminal = await this.repository.terminalPage(0);
    }
    for (const [items, kind] of [
      [pending, 'pending'],
      [terminal, 'terminal'],
    ] as const) {
      for (const item of items) {
        if (kind === 'pending') this.pendingCursor = item.id;
        else this.terminalCursor = item.id;
        try {
          await this.repository.dispatchIfCurrent(item, async (event) => {
            await this.publisher.publishProgressFenced(
              config.redis.progressActiveKey,
              config.redis.progressChannelPrefix,
              item.videoId,
              item.dispatchId,
              item.revision,
              item.attempt,
              item.id,
              JSON.stringify(event),
              config.redis.ttlSeconds,
            );
          });
        } catch (error) {
          console.error('Unable to publish progress; will retry', error);
        }
      }
    }
    await this.repository.prune();
  }

  start() {
    if (this.timer) return;
    const schedule = () => {
      if (this.running) return;
      this.running = this.flush()
        .catch((error) => console.error('Unable to load progress outbox', error))
        .finally(() => {
          this.running = undefined;
        });
    };
    schedule();
    this.timer = setInterval(schedule, 5000);
  }

  async stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }
}

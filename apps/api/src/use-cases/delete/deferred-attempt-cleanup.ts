import type {
  CleanupStorage,
  DeferredAttemptCleanupRepository,
} from '@/domain/repositories/deferred-cleanup.interface';

/** Retain intents: a stale worker can finish a PUT after a cleanup pass. */
export class DeferredAttemptCleanup {
  constructor(
    private readonly repository: DeferredAttemptCleanupRepository,
    private readonly storage: Pick<CleanupStorage, 'deletePrefix'>,
  ) {}

  private running = false;

  async run() {
    if (this.running) return;
    this.running = true;
    try {
      let cursor = '';
      for (;;) {
        const intents = await this.repository.listDueAttempts(cursor);
        if (!intents.length) break;
        for (const intent of intents) {
          try {
            await this.repository.cleanAttempt(intent, (prefix) =>
              this.storage.deletePrefix(prefix),
            );
          } catch (error) {
            console.error('Deferred attempt cleanup failed; will retry', error);
          }
        }
        cursor = intents[intents.length - 1].prefix;
      }
    } finally {
      this.running = false;
    }
  }
}

import config from '@/config/config';
import { prisma } from '@/infrastructure/database/prisma/prisma';
import RedisRepository from '@/repositories/redis/redis-repository';

export class TerminalProgressDispatcher {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private reconcileCursor = 0;
  private flushCursor = 0;
  private lastPrune = 0;
  constructor(private readonly redis: RedisRepository, private readonly db = prisma) {}

  async flush() {
    const page = () => this.db.terminalProgressOutbox.findMany({ where: { deliveredAt: null, id: { gt: this.flushCursor } }, orderBy: { id: 'asc' }, take: 100 });
    let pending = await page();
    if (!pending.length && this.flushCursor) { this.flushCursor = 0; pending = await page(); }
    for (const item of pending) {
      this.flushCursor = item.id;
      try {
        const [video, dispatch] = await Promise.all([
          this.db.video.findUnique({ where: { id: item.videoId } }),
          this.db.transcodeDispatch.findUnique({ where: { id: item.dispatchId } }),
        ]);
        if (video && dispatch?.videoId === item.videoId && dispatch.revision === item.revision && dispatch.attempt === item.attempt) {
          const payload = JSON.stringify({ id: item.videoId, dispatchId: item.dispatchId, revision: item.revision, attempt: item.attempt, sequence: item.id, status: item.status, percent: item.percent,
            updatedAt: item.createdAt, ...(video.thumbnailKey ? { isThumbnailReady: true } : {}) });
          await this.redis.publishProgressFenced(config.redis.progressActiveKey, config.redis.progressChannelPrefix,
            item.videoId, item.dispatchId, item.revision, item.attempt, item.id, payload, config.redis.ttlSeconds);
        }
        await this.db.terminalProgressOutbox.updateMany({ where: { id: item.id, deliveredAt: null }, data: { deliveredAt: new Date() } });
      } catch (error) { console.error('Unable to deliver terminal progress; will retry', error); }
    }
  }
  async reconcile() {
    const rows = await this.db.terminalProgressOutbox.findMany({
      where: { id: { gt: this.reconcileCursor }, deliveredAt: { not: null }, status: { in: ['ready', 'failed'] } },
      orderBy: { id: 'asc' }, take: 100,
    });
    if (!rows.length) { this.reconcileCursor = 0; return; }
    for (const item of rows) {
      const [video, dispatch] = await Promise.all([
        this.db.video.findUnique({ where: { id: item.videoId } }),
        this.db.transcodeDispatch.findUnique({ where: { id: item.dispatchId } }),
      ]);
      if (video && video.status === item.status && video.updatedAt.getTime() === item.videoUpdatedAt.getTime() &&
          dispatch?.videoId === item.videoId && dispatch.revision === item.revision && dispatch.attempt === item.attempt) {
        const payload = JSON.stringify({ id: item.videoId, dispatchId: item.dispatchId, revision: item.revision, attempt: item.attempt,
          sequence: item.id, status: item.status, percent: item.percent, updatedAt: item.createdAt,
          ...(video.thumbnailKey ? { isThumbnailReady: true } : {}) });
        await this.redis.publishProgressFenced(config.redis.progressActiveKey, config.redis.progressChannelPrefix,
          item.videoId, item.dispatchId, item.revision, item.attempt, item.id, payload, config.redis.ttlSeconds);
      }
      this.reconcileCursor = item.id;
    }
  }

  async pruneDelivered() {
    // Keep the latest terminal event per video for recovery after Redis data loss.
    await this.db.$executeRaw`
      DELETE FROM terminal_progress_outbox WHERE id IN (
        SELECT old.id FROM terminal_progress_outbox old
        WHERE old."deliveredAt" < now() - interval '7 days'
          AND (old.status NOT IN ('ready', 'failed') OR EXISTS (
            SELECT 1 FROM terminal_progress_outbox newer
            WHERE newer."videoId" = old."videoId" AND newer.id > old.id
              AND newer."deliveredAt" IS NOT NULL AND newer.status IN ('ready', 'failed')
          ))
        ORDER BY old.id LIMIT 1000
      )`;
  }

  start() {
    const tick = () => { if (!this.running) this.running = this.flush().then(() => this.reconcile()).then(async () => { if (Date.now() - this.lastPrune > 3600000) { await this.pruneDelivered(); this.lastPrune = Date.now(); } }).catch(console.error).finally(() => { this.running = undefined; }); };
    tick();
    this.timer = setInterval(tick, 5000);
  }
  async stop() { if (this.timer) clearInterval(this.timer); await this.running; }
}

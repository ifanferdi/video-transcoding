import config from '@/config/config';
import { prisma } from '@/infrastructure/database/prisma/prisma';
import RedisRepository from '@/repositories/redis/redis-repository';

export class TerminalProgressDispatcher {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  constructor(private readonly redis: RedisRepository, private readonly db = prisma) {}

  async flush() {
    const pending = await this.db.terminalProgressOutbox.findMany({ where: { deliveredAt: null }, orderBy: { id: 'asc' }, take: 100 });
    for (const item of pending) {
      try {
        const [video, dispatch] = await Promise.all([
          this.db.video.findUnique({ where: { id: item.videoId } }),
          this.db.transcodeDispatch.findUnique({ where: { id: item.dispatchId } }),
        ]);
        if (video && dispatch?.videoId === item.videoId && dispatch.revision === item.revision) {
          const payload = JSON.stringify({ id: item.videoId, status: item.status, percent: item.percent,
            updatedAt: item.createdAt, ...(video.thumbnailKey ? { isThumbnailReady: true } : {}) });
          await this.redis.publishProgressFenced(config.redis.progressActiveKey, config.redis.progressChannelPrefix,
            item.videoId, item.dispatchId, item.revision, item.id, payload, config.redis.ttlSeconds);
        }
        await this.db.terminalProgressOutbox.updateMany({ where: { id: item.id, deliveredAt: null }, data: { deliveredAt: new Date() } });
      } catch (error) { console.error('Unable to deliver terminal progress; will retry', error); }
    }
  }
  start() {
    const tick = () => { if (!this.running) this.running = this.flush().catch(console.error).finally(() => { this.running = undefined; }); };
    tick();
    this.timer = setInterval(tick, 5000);
  }
  async stop() { if (this.timer) clearInterval(this.timer); await this.running; }
}

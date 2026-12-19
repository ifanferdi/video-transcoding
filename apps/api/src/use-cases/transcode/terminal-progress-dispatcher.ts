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
        await this.db.$transaction(async (tx) => {
          const rows = await tx.$queryRaw<Array<{ status: string; thumbnailKey: string | null; updatedAt: Date }>>`
            SELECT status, "thumbnailKey", "updatedAt" FROM videos WHERE id = ${item.videoId} FOR UPDATE`;
          const current = await tx.terminalProgressOutbox.findUnique({ where: { id: item.id } });
          if (!current || current.deliveredAt) return;
          if (rows[0]?.status === item.status && rows[0].updatedAt.getTime() === item.videoUpdatedAt.getTime()) {
            const payload = JSON.stringify({ id: item.videoId, status: item.status,
              percent: item.status === 'ready' ? 100 : 0, updatedAt: item.createdAt,
              ...(rows[0].thumbnailKey ? { isThumbnailReady: true } : {}) });
            await this.redis.hset(config.redis.progressActiveKey, String(item.videoId), payload, config.redis.ttlSeconds);
            await this.redis.publish(config.redis.progressChannelPrefix, payload);
          }
          await tx.terminalProgressOutbox.update({ where: { id: item.id }, data: { deliveredAt: new Date() } });
        });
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

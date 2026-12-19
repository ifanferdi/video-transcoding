import config from '@/config/config';
import { ProgressEvent } from '@/domain/entities/models/video';
import progressHub from '@/infrastructure/redis/progress-hub';
import sseRegistry from '@/infrastructure/sse/sse-registry';
import BaseUseCase from '@/use-cases/_base-use-case';
import e from 'express';

const PROGRESS_ACTIVE_KEY = config.redis.progressActiveKey;
const HEARTBEAT_MS = 30_000;

/**
 * Stream progres semua transcode yang sedang berjalan.
 * Koneksi bersifat general (tanpa id) dan tidak ditutup server;
 * client menerima snapshot job aktif saat connect, lalu event live.
 */
export default class RealtimeProgressVideo extends BaseUseCase {
  async execute({ res }: { res: e.Response }) {
    const send = (event: ProgressEvent | string) =>
      res.write(`data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`);

    let closed = false;
    let unsubscribe: (() => void) | undefined;
    let release: (() => void) | undefined;
    res.on('close', () => {
      closed = true;
      unsubscribe?.();
      release?.();
    });

    // Subscribe first and buffer live updates while loading the snapshot. A snapshot
    // can overlap the buffer, but every update remains observable in order.
    let buffering = true;
    const buffered: ProgressEvent[] = [];
    unsubscribe = await progressHub.subscribe((event) => {
      if (buffering) buffered.push(event);
      else send(event);
    });
    if (closed) { unsubscribe(); return; }
    try {
      const active = await this.repositories.tools.redisRepository.hgetall(PROGRESS_ACTIVE_KEY);
      if (closed) return;
      const compare = (a: ProgressEvent, b: ProgressEvent) => {
        if (a.dispatchId !== undefined && a.revision !== undefined && a.sequence !== undefined &&
            b.dispatchId !== undefined && b.revision !== undefined && b.sequence !== undefined) {
          return a.dispatchId - b.dispatchId || a.revision - b.revision || (a.attempt ?? 0) - (b.attempt ?? 0) || a.sequence - b.sequence;
        }
        return new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime();
      };
      const snapshotEvents = new Map<string, ProgressEvent>();
      for (const [id, value] of Object.entries(active)) {
        try {
          const snapshot = JSON.parse(value) as ProgressEvent;
          const newer = buffered.some(event => String(event.id) === id && compare(event, snapshot) >= 0);
          if (!newer) { send(value); snapshotEvents.set(id, snapshot); }
        } catch { send(value); }
      }
      buffering = false;
      for (const event of buffered) {
        const snapshot = snapshotEvents.get(String(event.id));
        if (!snapshot || !(compare(event, snapshot) < 0)) send(event);
      }
    } catch (error) {
      unsubscribe();
      throw error;
    }

    release = sseRegistry.add(res);

    // const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), HEARTBEAT_MS);


  }
}

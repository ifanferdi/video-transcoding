import { prisma } from '@/infrastructure/database/prisma/prisma';
import S3StorageRepository from '@/repositories/filesystem/s3-storage-repository';

/** Retain intents: a stale worker can finish a PUT after a cleanup pass. */
export class DeferredAttemptCleanup {
  constructor(private readonly storage = new S3StorageRepository()) {}

  private running = false;

  async run() {
    if (this.running) return;
    this.running = true;
    try {
    let cursor = "";
    for (;;) {
      const intents = await prisma.$queryRaw<{prefix: string; videoId: number; dispatchId: number; revision: number; attempt: number}[]>`SELECT prefix, "videoId", "dispatchId", revision, attempt FROM attempt_cleanup_intents WHERE prefix > ${cursor} AND "nextCheckAt" <= clock_timestamp() ORDER BY prefix LIMIT 100`;
      if (!intents.length) break;
      for (const intent of intents) {
      try {
        await prisma.$transaction(async tx => {
          const [{locked}] = await tx.$queryRaw<{locked: boolean}[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${intent.prefix}, 0)) AS locked`;
          if (!locked) return;
          const due = await tx.$queryRaw<{prefix: string}[]>`SELECT prefix FROM attempt_cleanup_intents WHERE prefix = ${intent.prefix} AND "nextCheckAt" <= clock_timestamp()`;
          if (!due.length) return;
          await tx.$queryRaw`SELECT id FROM videos WHERE id = ${intent.videoId} FOR UPDATE`;
          const video = await tx.video.findUnique({where: {id: intent.videoId}});
          if (video?.hlsKey?.startsWith(`${intent.prefix}/`) || video?.thumbnailKey?.startsWith(`${intent.prefix}/`)) {
            if (video.status === 'ready' && video.hlsKey?.startsWith(`${intent.prefix}/`))
              await tx.$executeRaw`DELETE FROM attempt_cleanup_intents WHERE prefix = ${intent.prefix}`;
            return;
          }
          const dispatch = await tx.transcodeDispatch.findUnique({where: {id: intent.dispatchId}});
          const [{now}] = await tx.$queryRaw<{now: Date}[]>`SELECT clock_timestamp() AS now`;
          if (dispatch && dispatch.revision === intent.revision && dispatch.attempt === intent.attempt && dispatch.leaseUntil && dispatch.leaseUntil > now) return;
          await this.storage.deletePrefix(`${intent.prefix}/`);
          await tx.$executeRaw`UPDATE attempt_cleanup_intents SET checks = checks + 1, "nextCheckAt" = clock_timestamp() + make_interval(hours => LEAST(24, power(2, LEAST(checks, 5))::integer)) WHERE prefix = ${intent.prefix}`;
        }, {timeout: 120000});
      } catch (error) { console.error('Deferred attempt cleanup failed; will retry', error); }
      }
      cursor = intents[intents.length - 1].prefix;
    }
    } finally { this.running = false; }
  }
}

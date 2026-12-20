import { prisma } from '@/infrastructure/database/prisma/prisma';
import S3StorageRepository from '@/repositories/filesystem/s3-storage-repository';

/** Retain intents: a stale worker can finish a PUT after a cleanup pass. */
export class DeferredAttemptCleanup {
  constructor(private readonly storage = new S3StorageRepository()) {}

  async run() {
    let cursor = "";
    for (;;) {
      const intents = await prisma.$queryRaw<{prefix: string; videoId: number; dispatchId: number; revision: number; attempt: number}[]>`SELECT prefix, "videoId", "dispatchId", revision, attempt FROM attempt_cleanup_intents WHERE prefix > ${cursor} ORDER BY prefix LIMIT 100`;
      if (!intents.length) break;
      for (const intent of intents) {
      try {
        await prisma.$transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM videos WHERE id = ${intent.videoId} FOR UPDATE`;
          const video = await tx.video.findUnique({where: {id: intent.videoId}});
          if (video?.hlsKey?.startsWith(`${intent.prefix}/`) || video?.thumbnailKey?.startsWith(`${intent.prefix}/`)) return;
          const dispatch = await tx.transcodeDispatch.findUnique({where: {id: intent.dispatchId}});
          const [{now}] = await tx.$queryRaw<{now: Date}[]>`SELECT clock_timestamp() AS now`;
          if (dispatch && dispatch.revision === intent.revision && dispatch.attempt === intent.attempt && dispatch.leaseUntil && dispatch.leaseUntil > now) return;
          await this.storage.deletePrefix(`${intent.prefix}/`);
        }, {timeout: 120000});
      } catch (error) { console.error('Deferred attempt cleanup failed; will retry', error); }
      }
      cursor = intents[intents.length - 1].prefix;
    }
  }
}

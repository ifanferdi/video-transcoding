import { TrancodingStatus } from '@/domain/entities/types/transcode.types';
import { Repository } from '@/domain/repositories/database.interface';
import { sourceKeyToOutputPrefix } from '@/helpers/common.helper';
import { Prisma, Video } from '@/infrastructure/database/prisma/generated/client';
import { VideoStatus } from '@/infrastructure/database/prisma/generated/enums';
import { BatchPayload } from '@/infrastructure/database/prisma/generated/internal/prismaNamespace';
import DatabaseBaseRepository from '@/repositories/database/_database-base-repository';
import {
  CreateVideoDto,
  FindAllVideoDto,
  FindByIdVideoDto,
  UpdateVideoDto,
} from '@/validations/video-validation';

export default class VideoRepository
  extends DatabaseBaseRepository
  implements Repository<FindAllVideoDto, FindByIdVideoDto, CreateVideoDto, UpdateVideoDto>
{
  async recordProgress(
    id: number,
    dispatchId: number,
    revision: number,
    attempt: number,
    status: string,
    percent: number,
    data?: UpdateVideoDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { id: number }[]
      >`SELECT id FROM videos WHERE id = ${id} FOR UPDATE`;
      if (!rows.length) return false;
      const [{ db_now }] = await tx.$queryRaw<
        { db_now: Date }[]
      >`SELECT clock_timestamp() AS db_now`;
      const dispatch = await tx.transcodeDispatch.findUnique({ where: { id: dispatchId } });
      if (
        !dispatch ||
        dispatch.videoId !== id ||
        dispatch.revision !== revision ||
        dispatch.attempt !== attempt ||
        !dispatch.leaseUntil ||
        dispatch.leaseUntil <= db_now
      )
        return false;
      const video = data
        ? await tx.video.update({ where: { id }, data })
        : await tx.video.findUniqueOrThrow({ where: { id } });
      if (
        (status === TrancodingStatus.READY && data?.status === VideoStatus.ready) ||
        (status === TrancodingStatus.FAILED && data?.status === VideoStatus.failed)
      ) {
        await tx.transcodeDispatch.update({
          where: { id: dispatchId },
          data: {
            leaseUntil: null,
            deliveredAt: dispatch.deliveredAt ?? db_now,
            ...(status === TrancodingStatus.READY
              ? { completedRevision: revision, completedAttempt: attempt }
              : {}),
          },
        });
      }
      await tx.$executeRaw`INSERT INTO terminal_progress_outbox ("videoId", "dispatchId", revision, attempt, status, percent, "videoUpdatedAt") VALUES (${id}, ${dispatchId}, ${revision}, ${attempt}, ${status}, ${percent}, ${video.updatedAt})`;
      return true;
    });
  }

  async claimTranscode(id: number, duration: number, maxQuality: string) {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.video.updateMany({
        where: { id, status: { in: ['uploading', 'failed'] } },
        data: { status: 'queued', duration, maxQuality, error: null },
      });
      if (claimed.count)
        await tx.transcodeDispatch.upsert({
          where: { videoId: id },
          create: { videoId: id },
          update: { deliveredAt: null, leaseUntil: null, revision: { increment: 1 } },
        });
      return claimed.count === 1;
    });
  }

  async claimDispatch(videoId: number, dispatchId: number, revision: number) {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { id: number }[]
      >`SELECT id FROM videos WHERE id = ${videoId} FOR UPDATE`;
      if (!rows.length) return null;
      const [{ db_now }] = await tx.$queryRaw<
        { db_now: Date }[]
      >`SELECT clock_timestamp() AS db_now`;
      const dispatch = await tx.transcodeDispatch.findUnique({ where: { id: dispatchId } });
      const video = await tx.video.findUnique({ where: { id: videoId } });
      if (!dispatch || dispatch.videoId !== videoId || dispatch.revision !== revision || !video)
        return null;
      // Zero means this exact dispatch attempt already committed ready. This
      // allows BullMQ redelivery after a lost database response to complete.
      if (video.status === 'ready') {
        return dispatch.completedRevision === revision &&
          dispatch.completedAttempt === dispatch.attempt
          ? 0
          : null;
      }
      if (
        !['queued', 'failed'].includes(video.status) &&
        !(video.status === 'processing' && dispatch.leaseUntil && dispatch.leaseUntil <= db_now)
      )
        return null;
      const claim = await tx.transcodeDispatch.update({
        where: { id: dispatchId },
        data: { attempt: { increment: 1 }, leaseUntil: new Date(db_now.getTime() + 10000) },
      });
      await tx.video.update({ where: { id: videoId }, data: { status: 'processing' } });
      const prefix = `${sourceKeyToOutputPrefix(video.sourceKey)}/generation-${dispatchId}-${revision}-${claim.attempt}`;
      await tx.$executeRaw`INSERT INTO attempt_cleanup_intents (prefix, "videoId", "dispatchId", revision, attempt) VALUES (${prefix}, ${videoId}, ${dispatchId}, ${revision}, ${claim.attempt}) ON CONFLICT (prefix) DO NOTHING`;
      return claim.attempt;
    });
  }

  async renewDispatch(dispatchId: number, revision: number, attempt: number) {
    return (
      (await this.prisma
        .$executeRaw`UPDATE transcode_dispatches SET "leaseUntil" = clock_timestamp() + interval '10 seconds'
      WHERE id = ${dispatchId} AND revision = ${revision} AND attempt = ${attempt} AND "leaseUntil" > clock_timestamp()`) ===
      1
    );
  }

  async destroyIfStatus(id: number, status: Video['status']) {
    return (await this.prisma.video.deleteMany({ where: { id, status } })).count === 1;
  }

  async destroyAfterCleanup(
    id: number,
    cleanup: (video: Video) => Promise<void>,
    abortKey?: string,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<
          { id: number }[]
        >`SELECT id FROM videos WHERE id = ${id} FOR UPDATE`;
        if (!rows.length) {
          if (abortKey)
            await tx.multipartCleanup.updateMany({
              where: { key: abortKey },
              data: { aborted: true, expiresAt: new Date(Date.now() + 86400000) },
            });
          return false;
        }
        const video = await tx.video.findUniqueOrThrow({ where: { id } });
        await cleanup(video);
        await tx.video.delete({ where: { id } });
        if (abortKey)
          await tx.multipartCleanup.update({
            where: { key: abortKey },
            data: { aborted: true, expiresAt: new Date(Date.now() + 86400000) },
          });
        return true;
      },
      { timeout: 120000 },
    );
  }

  async withLockedVideo<T>(id: number, action: (video: Video) => Promise<T>): Promise<T | null> {
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<
          { id: number }[]
        >`SELECT id FROM videos WHERE id = ${id} FOR UPDATE`;
        if (!rows.length) return null;
        return action(await tx.video.findUniqueOrThrow({ where: { id } }));
      },
      { timeout: 120000 },
    );
  }

  findTranscodeDispatch(id: number) {
    return this.prisma.transcodeDispatch.findUnique({ where: { videoId: id } });
  }

  findBySourceKey(sourceKey: string) {
    return this.prisma.video.findFirst({ where: { sourceKey } });
  }

  putMultipartCleanup(data: { key: string; videoId?: number; uploadId?: string; expiresAt: Date }) {
    return this.prisma.multipartCleanup.upsert({
      where: { key: data.key },
      create: data,
      update: data,
    });
  }
  listExpiredMultipartCleanup(now: Date, cursor?: string) {
    return this.prisma.multipartCleanup.findMany({
      where: { expiresAt: { lte: now }, ...(cursor ? { key: { gt: cursor } } : {}) },
      orderBy: { key: 'asc' },
      take: 100,
    });
  }
  findMultipartByUpload(videoId: number, uploadId: string) {
    return this.prisma.multipartCleanup.findFirst({ where: { videoId, uploadId } });
  }
  findMultipartCleanup(key: string) {
    return this.prisma.multipartCleanup.findUnique({ where: { key } });
  }
  removeMultipartCleanup(key: string) {
    return this.prisma.multipartCleanup.deleteMany({ where: { key } });
  }
  removeExpiredMultipartCleanup(key: string, now: Date, aborted: boolean) {
    return this.prisma.multipartCleanup.deleteMany({
      where: { key, aborted, expiresAt: { lte: now } },
    });
  }

  async scheduleSingleCleanupAndDelete(id: number) {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { id: number }[]
      >`SELECT id FROM videos WHERE id = ${id} FOR UPDATE`;
      if (!rows.length) return 'missing' as const;
      const video = await tx.video.findUniqueOrThrow({ where: { id } });
      if (video.status !== 'uploading') return 'changed' as const;
      if (await tx.multipartCleanup.findUnique({ where: { key: video.sourceKey } }))
        return 'multipart' as const;
      await tx.pendingVideoCleanup.upsert({
        where: { sourceKey: video.sourceKey },
        create: { sourceKey: video.sourceKey },
        update: {},
      });
      await tx.video.delete({ where: { id } });
      return 'scheduled' as const;
    });
  }
  async findAll<T = Video>(params: Partial<FindAllVideoDto>) {
    const page = params?.page || 1;
    const limit = params?.limit || 10;
    const offset = (page - 1) * Number(limit);

    const query: Prisma.VideoFindManyArgs = {
      skip: offset,
      take: limit === -1 ? undefined : limit,
      where: this.queryVideoRepository.handleWhere(params),
      orderBy: this.queryVideoRepository.handleOrderBy(params),
      select: this.queryVideoRepository.handleSelect(params?.columns),
    };

    return this.prisma.video.findMany(query) as Promise<T[]>;
  }

  count(params: Partial<FindAllVideoDto>) {
    return this.prisma.video.count({ where: this.queryVideoRepository.handleWhere(params) });
  }

  async findOne<T = Video>(params: FindByIdVideoDto) {
    return this.prisma.video.findFirst({
      where: this.queryVideoRepository.handleWhere(params),
      select: this.queryVideoRepository.handleSelect(params?.columns),
    }) as Promise<T | null>;
  }

  async store<T = Video>(data: CreateVideoDto) {
    return this.prisma.video.create({ data }).finally() as Promise<T>;
  }

  bulkStore<T = Video>(data: CreateVideoDto[]) {
    return this.prisma.video.createManyAndReturn({ data, skipDuplicates: true }) as Promise<T[]>;
  }

  update<T = Video>(data: UpdateVideoDto) {
    return this.prisma.video.update({ where: { id: data.id }, data }).finally() as Promise<T>;
  }

  destroy<T = BatchPayload | Video>(id: number | number[]) {
    if (id instanceof Array)
      return this.prisma.video.deleteMany({ where: { id: { in: id } } }) as Promise<T>;

    return this.prisma.video.delete({ where: { id } }).finally() as Promise<T>;
  }
}

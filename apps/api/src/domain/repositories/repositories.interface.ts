import { ProgressEvent, ResponseVideo } from '@/domain/entities/models/video';
import {
  CreateVideoDto,
  FindAllVideoDto,
  FindByIdVideoDto,
  UpdateVideoDto,
} from '@/validations/video-validation';

interface MultipartCleanup {
  key: string;
  videoId: number | null;
  uploadId: string | null;
  expiresAt: Date;
  aborted: boolean;
}

interface VideoRepository {
  findAll<T = ResponseVideo>(params: Partial<FindAllVideoDto>): Promise<T[]>;
  count(params: Partial<FindAllVideoDto>): Promise<number>;
  findOne<T = ResponseVideo>(params: FindByIdVideoDto): Promise<T | null>;
  store<T = ResponseVideo>(data: CreateVideoDto): Promise<T>;
  destroy(id: number): Promise<unknown>;
  claimTranscode(id: number, duration: number, maxQuality: string): Promise<boolean>;
  claimDispatch(videoId: number, dispatchId: number, revision: number): Promise<number | null>;
  renewDispatch(dispatchId: number, revision: number, attempt: number): Promise<boolean>;
  recordProgress(
    id: number,
    dispatchId: number,
    revision: number,
    attempt: number,
    status: string,
    percent: number,
    data?: UpdateVideoDto,
  ): Promise<boolean>;
  destroyAfterCleanup(
    id: number,
    cleanup: (video: ResponseVideo) => Promise<void>,
    abortKey?: string,
  ): Promise<boolean>;
  withLockedVideo<T>(id: number, action: (video: ResponseVideo) => Promise<T>): Promise<T | null>;
  findTranscodeDispatch(id: number): Promise<{ id: number; revision: number } | null>;
  findBySourceKey(sourceKey: string): Promise<ResponseVideo | null>;
  putMultipartCleanup(data: {
    key: string;
    videoId?: number;
    uploadId?: string;
    expiresAt: Date;
  }): Promise<unknown>;
  listExpiredMultipartCleanup(now: Date, cursor?: string): Promise<MultipartCleanup[]>;
  findMultipartByUpload(videoId: number, uploadId: string): Promise<MultipartCleanup | null>;
  findMultipartCleanup(key: string): Promise<MultipartCleanup | null>;
  removeMultipartCleanup(key: string): Promise<unknown>;
  removeExpiredMultipartCleanup(
    key: string,
    now: Date,
    aborted: boolean,
  ): Promise<{ count: number }>;
  scheduleSingleCleanupAndDelete(
    id: number,
  ): Promise<'missing' | 'changed' | 'multipart' | 'scheduled'>;
}

interface StorageRepository {
  upload(file: Buffer, key: string): Promise<unknown>;
  delete(key: string): Promise<void>;
  deleteExact(key: string): Promise<void>;
  deletePrefix(prefix: string): Promise<number>;
  isExist(key: string): Promise<boolean>;
  getUrl(key: string, expiresIn?: number): Promise<string>;
  getInternalUrl(key: string, expiresIn?: number): Promise<string>;
  getPresignUrl(key: string, size: number, expiresIn?: number): Promise<string>;
  createMultipartUpload(key: string, contentType?: string): Promise<string>;
  presignPartUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    expiresIn?: number,
  ): Promise<string>;
  completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: Array<{ partNumber: number; etag: string }>,
  ): Promise<unknown>;
  abortMultipartUpload(key: string, uploadId: string): Promise<void>;
  listMultipartUploadIds(key: string): Promise<string[]>;
  downloadFile(key: string, destPath: string): Promise<void>;
}

interface RedisRepository {
  get<T = string>(key: string): Promise<T | null>;
  set(key: string, value: unknown, expiredTime?: number): Promise<unknown>;
  delete(key: string): Promise<unknown>;
  publish(channel: string, payload: string): Promise<void>;
  hset(key: string, field: string, value: unknown, expiredTime?: number): Promise<void>;
  hdel(key: string, field: string): Promise<unknown>;
  hgetall(key: string): Promise<Record<string, string>>;
}

interface BullmqRepository {
  getQueue(queue: string): {
    getJob(
      id: string,
    ): Promise<{ getState(): Promise<string>; remove(): Promise<void> } | undefined>;
  };
}

export interface Repositories {
  videoRepository: VideoRepository;
  tools: {
    storageRepository: StorageRepository;
    bullmqRepository: BullmqRepository;
    redisRepository: RedisRepository;
    progressHub: { subscribe(listener: (event: ProgressEvent) => void): Promise<() => void> };
  };
}

export default Repositories;

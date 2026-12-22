export interface DeferredVideoCleanupRepository {
  listDueVideos(cursor?: string): Promise<{ sourceKey: string; checks: number }[]>;
  rescheduleVideo(sourceKey: string, nextCheckAt: Date): Promise<unknown>;
}

export interface CleanupStorage {
  deleteExact(key: string): Promise<void>;
  deletePrefix(prefix: string): Promise<unknown>;
}

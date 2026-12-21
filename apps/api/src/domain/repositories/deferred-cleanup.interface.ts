export interface AttemptCleanupIntent {
  prefix: string;
  videoId: number;
  dispatchId: number;
  revision: number;
  attempt: number;
}

export interface DeferredAttemptCleanupRepository {
  listDueAttempts(cursor: string): Promise<AttemptCleanupIntent[]>;
  cleanAttempt(
    intent: AttemptCleanupIntent,
    deletePrefix: (prefix: string) => Promise<unknown>,
  ): Promise<void>;
}

export interface DeferredVideoCleanupRepository {
  listDueVideos(cursor?: string): Promise<{ sourceKey: string; checks: number }[]>;
  rescheduleVideo(sourceKey: string, nextCheckAt: Date): Promise<unknown>;
}

export interface CleanupStorage {
  deleteExact(key: string): Promise<void>;
  deletePrefix(prefix: string): Promise<unknown>;
}

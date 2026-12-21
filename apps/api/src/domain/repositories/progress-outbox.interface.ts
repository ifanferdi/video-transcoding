import type { ProgressEvent } from '@/domain/entities/models/video';

export interface ProgressOutboxItem {
  id: number;
  videoId: number;
  dispatchId: number;
  revision: number;
  attempt: number;
  percent: number;
  status: ProgressEvent['status'];
  videoUpdatedAt: Date;
}

export interface ProgressOutboxRepository {
  pendingPage(cursor: number): Promise<ProgressOutboxItem[]>;
  terminalPage(cursor: number): Promise<ProgressOutboxItem[]>;
  dispatchIfCurrent(
    item: ProgressOutboxItem,
    publish: (event: ProgressEvent) => Promise<void>,
  ): Promise<void>;
  prune(): Promise<void>;
}

export interface ProgressPublisher {
  publishProgressFenced(
    key: string,
    channel: string,
    videoId: number,
    dispatchId: number,
    revision: number,
    attempt: number,
    sequence: number,
    message: string,
    ttl: number,
  ): Promise<unknown>;
}

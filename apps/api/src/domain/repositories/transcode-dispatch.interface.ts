export type DispatchCandidate = { id: number; videoId: number; revision: number };
export type QueuedDispatchCandidate = DispatchCandidate & { cursorVideoId: number; due: boolean };
export type ExpiredDispatchCandidate = DispatchCandidate & { cursorLease: string };

export interface TranscodeDispatchRepository {
  pendingPage(cursor: number): Promise<DispatchCandidate[]>;
  queuedPage(cursor: number): Promise<QueuedDispatchCandidate[]>;
  expiredPage(leaseCursor: string, cursor: number): Promise<ExpiredDispatchCandidate[]>;
  dispatchIfCurrent(item: DispatchCandidate, publish: () => Promise<void>): Promise<void>;
}

export interface TranscodeDispatchQueue {
  publishJob(
    queue: string,
    data: { id: number; dispatchId: number; revision: number },
    delay: number,
    removeOnComplete: boolean,
    removeOnFail: boolean,
    jobId: string,
  ): Promise<{ getState(): Promise<string>; retry(): Promise<void> }>;
}

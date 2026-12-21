import { expect, mock, test } from 'bun:test';

let repositories: any;
mock.module('@/use-cases/_base-use-case', () => ({
  default: class {
    repositories = repositories;
  },
}));
const { default: TranscodeJobListener } =
  await import('../src/use-cases/transcode/transcode-job-listener');

test('ready is recorded without publishing directly from the worker', async () => {
  const calls: string[] = [];
  repositories = {
    videoRepository: {
      claimDispatch: async () => 1,
      findOne: async () => ({ sourceKey: 'video/source.mp4' }),
      recordProgress: async (
        _id: number,
        _dispatch: number,
        _revision: number,
        _attempt: number,
        status: string,
      ) => {
        calls.push(`commit:${status}`);
        return true;
      },
    },
    tools: {
      redisRepository: {
        hset: async (_key: string, _id: string, message: string) => {
          calls.push(`publish:${JSON.parse(message).status}`);
        },
        publish: async () => {},
      },
    },
  };
  const worker = new TranscodeJobListener(null as any);
  (worker as any).processTranscodeJob = async () => ({
    masterPlaylistKey: 'master',
    thumbnailKey: 'thumb',
  });
  await worker.execute({ id: 1, dispatchId: 2, revision: 1 });
  expect(calls).toEqual(['commit:ready']);
});

test('Redis unavailability does not prevent recording completed video', async () => {
  const updates: any[] = [];
  repositories = {
    videoRepository: {
      findOne: async () => ({ sourceKey: 'video/source.mp4' }),
      update: async (value: any) => {
        updates.push(value);
      },
    },
    tools: {
      redisRepository: {
        hset: async () => {
          throw new Error('redis unavailable');
        },
        publish: async () => {},
      },
    },
  };
  repositories.videoRepository.claimDispatch = async () => {
    updates.push({ status: 'processing' });
    return 1;
  };
  repositories.videoRepository.recordProgress = async (
    _id: number,
    _dispatch: number,
    _revision: number,
    _attempt: number,
    status: string,
    _percent: number,
    data: any,
  ) => {
    if (data) updates.push(data);
    return true;
  };
  const worker = new TranscodeJobListener(null as any);
  (worker as any).processTranscodeJob = async () => ({
    masterPlaylistKey: 'master.m3u8',
    thumbnailKey: 'thumb.jpg',
  });
  await expect(worker.execute({ id: 1, dispatchId: 2, revision: 1 })).resolves.toBeUndefined();
  expect(updates.map((update) => update.status)).toEqual(['processing', 'ready']);
});

test('recording intermediate progress does not prevent ready', async () => {
  const updates: any[] = [];
  repositories = {
    videoRepository: {
      findOne: async () => ({ sourceKey: 'video/source.mp4' }),
      update: async (value: any) => updates.push(value),
    },
    tools: {
      redisRepository: {
        hset: async () => {
          throw new Error('redis unavailable');
        },
        publish: async () => {},
      },
    },
  };
  repositories.videoRepository.claimDispatch = async () => {
    updates.push({ status: 'processing' });
    return 1;
  };
  repositories.videoRepository.recordProgress = async (
    _id: number,
    _dispatch: number,
    _revision: number,
    _attempt: number,
    status: string,
    _percent: number,
    data: any,
  ) => {
    if (data) updates.push(data);
    return true;
  };
  const worker = new TranscodeJobListener(null as any);
  (worker as any).processTranscodeJob = async (_: any, progress: any) => {
    progress('processing', 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { masterPlaylistKey: 'master.m3u8', thumbnailKey: 'thumb.jpg' };
  };
  await expect(worker.execute({ id: 1, dispatchId: 2, revision: 1 })).resolves.toBeUndefined();
  expect(updates.map((update) => update.status)).toEqual(['processing', 'ready']);
});

test('a terminal database failure does not mark completed transcoding as failed', async () => {
  const updates: any[] = [];
  repositories = {
    videoRepository: {
      findOne: async () => ({ sourceKey: 'video/source.mp4' }),
      update: async (value: any) => updates.push(value),
      claimDispatch: async () => {
        updates.push({ status: 'processing' });
        return 1;
      },
      recordProgress: async (
        _id: number,
        _dispatch: number,
        _revision: number,
        _attempt: number,
        _status: string,
        _percent: number,
        data: any,
      ) => {
        updates.push(data);
        throw new Error('db offline');
      },
    },
    tools: { redisRepository: { hset: async () => {}, publish: async () => {} } },
  };
  const worker = new TranscodeJobListener(null as any);
  (worker as any).processTranscodeJob = async () => ({
    masterPlaylistKey: 'master',
    thumbnailKey: 'thumb',
  });
  await expect(worker.execute({ id: 1, dispatchId: 2, revision: 1 })).rejects.toThrow('db offline');
  expect(updates.map((x) => x.status)).toEqual(['processing', 'ready']);
});

test('a lost response after the ready transaction commits is treated as success', async () => {
  let committed = false;
  repositories = {
    videoRepository: {
      claimDispatch: async () => 1,
      findOne: async () =>
        committed
          ? { status: 'ready', hlsKey: 'master', thumbnailKey: 'thumb' }
          : { sourceKey: 'video/source.mp4' },
      recordProgress: async () => {
        committed = true;
        throw new Error('connection lost after commit');
      },
    },
    tools: {
      redisRepository: {},
      storageRepository: {
        deletePrefix: async () => {
          throw new Error('must not delete');
        },
      },
    },
  };
  const worker = new TranscodeJobListener(null as any);
  (worker as any).processTranscodeJob = async () => ({
    masterPlaylistKey: 'master',
    thumbnailKey: 'thumb',
  });
  await expect(worker.execute({ id: 1, dispatchId: 2, revision: 1 })).resolves.toBeUndefined();
});

test('redelivery of an already committed dispatch completes without retranscoding', async () => {
  repositories = { videoRepository: { claimDispatch: async () => 0 }, tools: {} };
  const worker = new TranscodeJobListener(null as any);
  (worker as any).processTranscodeJob = async () => {
    throw new Error('must not transcode');
  };
  await expect(worker.execute({ id: 1, dispatchId: 2, revision: 1 })).resolves.toBeUndefined();
});

test('a rejected terminal write cannot report job success', async () => {
  repositories = {
    videoRepository: {
      claimDispatch: async () => 1,
      findOne: async () => ({ sourceKey: 'video/source.mp4' }),
      recordProgress: async () => false,
    },
    tools: { redisRepository: {}, storageRepository: { deletePrefix: async () => {} } },
  };
  const worker = new TranscodeJobListener(null as any);
  (worker as any).processTranscodeJob = async () => ({
    masterPlaylistKey: 'master',
    thumbnailKey: 'thumb',
  });
  await expect(worker.execute({ id: 1, dispatchId: 2, revision: 1 })).rejects.toThrow(
    'lease lost before completion',
  );
});

test('waits for pending heartbeat before committing ready and cleans only stale output', async () => {
  const originalInterval = globalThis.setInterval;
  const originalClear = globalThis.clearInterval;
  let tick!: () => void;
  let resolveHeartbeat!: (ok: boolean) => void;
  let resolveTranscode!: (result: any) => void;
  const updates: string[] = [],
    cleaned: string[] = [];
  globalThis.setInterval = ((fn: () => void) => {
    tick = fn;
    return 1 as any;
  }) as any;
  globalThis.clearInterval = (() => {}) as any;
  repositories = {
    videoRepository: {
      claimDispatch: async () => 1,
      renewDispatch: () =>
        new Promise<boolean>((resolve) => {
          resolveHeartbeat = resolve;
        }),
      findOne: async () => ({ sourceKey: 'videos/source/2026/fixture.mp4' }),
      recordProgress: async (
        _id: number,
        _dispatch: number,
        _revision: number,
        _attempt: number,
        status: string,
      ) => {
        updates.push(status);
        return true;
      },
    },
    tools: {
      storageRepository: { deletePrefix: async (prefix: string) => cleaned.push(prefix) },
      redisRepository: {},
    },
  };
  try {
    const worker = new TranscodeJobListener(null as any);
    (worker as any).processTranscodeJob = () =>
      new Promise((resolve) => {
        resolveTranscode = resolve;
      });
    const execution = worker.execute({ id: 1, dispatchId: 2, revision: 1 });
    await Promise.resolve();
    await Promise.resolve();
    tick();
    resolveTranscode({ masterPlaylistKey: 'master', thumbnailKey: 'thumb' });
    await Promise.resolve();
    expect(updates).toEqual([]);
    resolveHeartbeat(false);
    await expect(execution).rejects.toThrow('lease lost');
    expect(updates).toEqual([]);
    expect(cleaned).toHaveLength(1);
  } finally {
    globalThis.setInterval = originalInterval;
    globalThis.clearInterval = originalClear;
  }
});

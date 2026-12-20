import { describe, expect, test } from 'bun:test';
import { requireQuiescence } from '../src/maintenance/legacy-quiesce';
import { Queue, createBunRedisClient } from 'bullmq';
import { RedisClient } from 'bun';

describe('legacy maintenance gate', () => {
  test('requires explicit shutdown acknowledgement and rejects outstanding work', async () => {
    let calls = 0;
    const queue = { getJobCounts: async () => { calls++; return { active: 1 }; } };
    await expect(requireQuiescence(queue, false)).rejects.toThrow();
    expect(calls).toBe(0);
    await expect(requireQuiescence(queue, true)).rejects.toThrow();
  });
  test('permits the operator to proceed only with an empty queue', async () => {
    await expect(requireQuiescence({ getJobCounts: async () => ({ active: 0, waiting: 0 }) }, true)).rejects.toThrow();
    await expect(requireQuiescence({ getJobCounts: async (...types: string[]) => Object.fromEntries(types.map(type => [type, 0])) }, true)).resolves.toBeUndefined();
  });
});

test.skipIf(!process.env.LEGACY_TEST_REDIS_PORT)('real BullMQ rejects pending jobs and permits empty queues', async () => {
  const connection = createBunRedisClient(new RedisClient(`redis://127.0.0.1:${process.env.LEGACY_TEST_REDIS_PORT}`));
  const queue = new Queue(`legacy-test-${Date.now()}`, { connection });
  try {
    await requireQuiescence(queue, true);
    const job = await queue.add('legacy', { id: 1 });
    await expect(requireQuiescence(queue, true)).rejects.toThrow();
    await job.remove();
    await requireQuiescence(queue, true);
  } finally { await queue.obliterate({ force: true }); await queue.close(); await connection.quit(); }
});

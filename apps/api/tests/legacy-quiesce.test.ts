import { describe, expect, test } from 'bun:test';
import { requireQuiescence } from '../src/maintenance/legacy-quiesce';

describe('legacy maintenance gate', () => {
  test('requires explicit shutdown acknowledgement and rejects outstanding work', async () => {
    let calls = 0;
    const queue = { getJobCounts: async () => { calls++; return { active: 1 }; } };
    await expect(requireQuiescence(queue, false)).rejects.toThrow();
    expect(calls).toBe(0);
    await expect(requireQuiescence(queue, true)).rejects.toThrow();
  });
  test('permits the operator to proceed only with an empty queue', async () => {
    await expect(requireQuiescence({ getJobCounts: async () => ({ active: 0, waiting: 0 }) }, true)).resolves.toBeUndefined();
  });
});

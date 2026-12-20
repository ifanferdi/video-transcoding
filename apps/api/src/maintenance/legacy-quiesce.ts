// Retained failed/completed jobs must also be removed: an operator could
// otherwise retry an old non-fenced job after the video has been deleted.
const outstanding = ['active', 'waiting', 'paused', 'delayed', 'prioritized', 'waiting-children', 'failed', 'completed'] as const;

/** All producers and workers must remain stopped throughout this maintenance. */
export async function requireQuiescence(queue: { getJobCounts: (...types: any[]) => Promise<Record<string, number>> }, acknowledged: boolean) {
  if (!acknowledged) throw new Error('Stop all API instances, producers and workers and acknowledge the maintenance window.');
  const counts = await queue.getJobCounts(...outstanding);
  if (outstanding.some(state => !Number.isSafeInteger(counts[state]) || counts[state] !== 0)) throw new Error(`Queue has outstanding or unknown work: ${JSON.stringify(counts)}`);
}

/** A failed scan must not terminate the process; the scheduler retries later. */
export async function runMultipartCleanup(cleanup: () => Promise<void>) {
  try { await cleanup(); }
  catch (error) { console.error('Multipart cleanup scan failed; will retry', error); }
}

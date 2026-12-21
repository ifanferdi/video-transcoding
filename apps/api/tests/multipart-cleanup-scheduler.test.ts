import { expect, test } from 'bun:test';
import { runMultipartCleanup } from '../src/use-cases/video/upload/run-multipart-cleanup';

test('a failed cleanup scan is contained and a later scan can run', async () => {
  let attempts = 0;
  const scan = async () => { attempts++; if (attempts === 1) throw new Error('fixture database offline'); };
  await expect(runMultipartCleanup(scan)).resolves.toBeUndefined();
  await expect(runMultipartCleanup(scan)).resolves.toBeUndefined();
  expect(attempts).toBe(2);
});

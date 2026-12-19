import { expect, test } from 'bun:test';
import express from 'express';
import VideoController from '../src/adapters/http/controller/video-controller';
import errorHandler from '../src/adapters/http/webserver/error-handler';

test('video listing validates page at HTTP boundary', async () => {
  const app = express();
  const calls: unknown[] = [];
  const controller = new VideoController({ videoUseCase: { findAllVideo: { execute: async (input: unknown) => { calls.push(input); return { data: [] }; } } } } as any);
  app.get('/videos', controller.findAll);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No port');
    const url = `http://127.0.0.1:${address.port}/videos`;
    for (const page of ['-1', '0', '1.5', '', 'abc']) {
      expect((await fetch(`${url}?page=${page}`)).status).toBe(400);
    }
    expect(calls).toHaveLength(0);
    expect((await fetch(`${url}?page=2&limit=-1`)).status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ page: 2, limit: -1 });
  } finally { server.close(); }
});

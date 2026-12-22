import { expect, test } from 'bun:test';
import express from 'express';
import VideoController from '../src/adapters/http/controller/video-controller';
import errorHandler from '../src/adapters/http/webserver/error-handler';
import Generate from '../src/use-cases/video/upload/generate-multipart-presign-url';
import Presign from '../src/use-cases/video/upload/presign-part-url';
import Complete from '../src/use-cases/video/upload/complete-multipart-upload';

test('multipart session binds parts to the video and permits completion retries', async () => {
  let session: any;
  let video: any;
  let completed = false;
  let completions = 0;
  const repositories = {
    videoRepository: {
      store: async (data: any) => (video = { ...data, id: 11 }),
      findOne: async ({ id }: any) => id === 11 ? video : { ...video, id, sourceKey: 'different' },
      withLockedVideo: async (_id: number, action: any) => action(video),
      putMultipartCleanup: async () => {}, removeMultipartCleanup: async () => {}, findMultipartCleanup: async () => completed ? null : {},
    },
    tools: {
      redisRepository: { set: async (_: string, value: any) => { session = value; }, hset: async () => {}, hdel: async () => {}, get: async () => session, hgetall: async () => completed ? {} : { [session.key]: '{}' } },
      storageRepository: {
        createMultipartUpload: async () => 'upload-1',
        presignPartUrl: async (_: string, __: string, n: number) => `https://storage.test/${n}`,
        isExist: async () => completed,
        completeMultipartUpload: async () => { completed = true; completions++; throw Object.assign(new Error('already completed'), { name: 'NoSuchUpload' }); },
      },
    },
  };
  const build = (type: any) => Object.assign(Object.create(type.prototype), { repositories });
  const controller = new VideoController({ videoUseCase: {
    GenerateMultipartPresignUrl: build(Generate), presignPartUrl: build(Presign), completeMultipartUpload: Object.assign(build(Complete), { completeUpload: { execute: async () => video } }),
  }} as any);
  const app = express(); app.use(express.json());
  app.post('/multipart', controller.createMultipart);
  app.post('/:id/parts', controller.presignParts);
  app.post('/:id/complete', controller.completeMultipart);
  app.use(errorHandler);
  const server = app.listen(0); await new Promise<void>((resolve) => server.once('listening', resolve));
  try {
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('No port');
    const base = `http://127.0.0.1:${address.port}`;
    const post = (path: string, data: unknown) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
    const init = await post('/multipart', { filename: 'test.mp4', fileType: 'video', contentType: 'video/mp4', fileSize: 1024, thumbnailTimestamp: 7 });
    expect(init.status).toBe(201); expect((await init.json()).thumbnailTimestamp).toBe(7);
    expect((await post('/12/parts', { uploadId: 'upload-1', partNumbers: [1] })).status).toBe(400);
    expect((await post('/11/parts', { uploadId: 'upload-1', partNumbers: [2] })).status).toBe(400);
    const parts = { uploadId: 'upload-1', parts: [{ partNumber: 1, etag: 'etag' }] };
    expect((await post('/11/complete', parts)).status).toBe(200);
    expect((await post('/11/parts', { uploadId: 'upload-1', partNumbers: [1] })).status).toBe(400);
    expect((await post('/11/complete', parts)).status).toBe(200);
    expect(completions).toBe(1);
  } finally { server.close(); }
});

test('failed initialization aborts the multipart upload and removes its record', async () => {
  const calls: string[] = [];
  const repositories = {
    videoRepository: { store: async (data: any) => ({ ...data, id: 11 }), destroy: async () => { calls.push('destroy'); }, putMultipartCleanup: async () => {}, removeMultipartCleanup: async () => {} },
    tools: {
      redisRepository: { set: async () => {}, hset: async () => {}, hdel: async () => {}, delete: async () => { calls.push('delete-session'); } },
      storageRepository: {
        createMultipartUpload: async () => 'upload-1',
        presignPartUrl: async () => { throw new Error('presign failed'); },
        abortMultipartUpload: async () => { calls.push('abort'); },
      },
    },
  };
  const generate = Object.assign(Object.create(Generate.prototype), { repositories });
  const controller = new VideoController({ videoUseCase: { GenerateMultipartPresignUrl: generate } } as any);
  const app = express(); app.use(express.json()); app.post('/multipart', controller.createMultipart); app.use(errorHandler);
  const server = app.listen(0); await new Promise<void>((resolve) => server.once('listening', resolve));
  try {
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('No port');
    const response = await fetch(`http://127.0.0.1:${address.port}/multipart`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filename: 'test.mp4', fileType: 'video', contentType: 'video/mp4', fileSize: 1024 }) });
    expect(response.status).toBe(500);
    expect(calls).toEqual(['abort', 'delete-session', 'destroy']);
  } finally { server.close(); }
});

test('failed abort keeps cleanup metadata and video after init failure', async () => {
  const entries = new Map<string, any>();
  let destroyed = false;
  const repositories = {
    videoRepository: { store: async (data: any) => ({ ...data, id: 11 }), destroy: async () => { destroyed = true; }, putMultipartCleanup: async () => {}, removeMultipartCleanup: async () => {} },
    tools: {
      redisRepository: {
        set: async () => {}, delete: async () => {},
        hset: async (_: string, key: string, value: any) => { entries.set(key, value); },
        hdel: async (_: string, key: string) => { entries.delete(key); },
      },
      storageRepository: {
        createMultipartUpload: async () => 'upload-1',
        presignPartUrl: async () => { throw new Error('presign failed'); },
        abortMultipartUpload: async () => { throw new Error('storage unavailable'); },
      },
    },
  };
  const generate = Object.assign(Object.create(Generate.prototype), { repositories });
  const controller = new VideoController({ videoUseCase: { GenerateMultipartPresignUrl: generate } } as any);
  const app = express(); app.use(express.json()); app.post('/multipart', controller.createMultipart); app.use(errorHandler);
  const server = app.listen(0); await new Promise<void>((resolve) => server.once('listening', resolve));
  try {
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('No port');
    const response = await fetch(`http://127.0.0.1:${address.port}/multipart`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filename: 'test.mp4', fileType: 'video', contentType: 'video/mp4', fileSize: 1024 }) });
    expect(response.status).toBe(500);
    expect(destroyed).toBe(false);
    expect([...entries.values()][0]).toMatchObject({ id: 11, uploadId: 'upload-1' });
  } finally { server.close(); }
});

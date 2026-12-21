import { test, expect } from 'bun:test';
import express from 'express';
import { writeAuth } from '../src/adapters/http/webserver/write-auth';

test('write authorization rejects missing and wrong credentials before handler', async () => {
  process.env.OPERATOR_TOKEN = 'test-secret';
  process.env.OPERATOR_TOKEN_PREVIOUS = 'old-secret';
  const app = express();
  let calls = 0;
  app.post('/', writeAuth, (_req, res) => { calls++; res.sendStatus(204); });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No port');
    const url = `http://127.0.0.1:${address.port}/`;
    expect((await fetch(url, { method: 'POST' })).status).toBe(401);
    expect((await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer wrong' } })).status).toBe(401);
    expect(calls).toBe(0);
    expect((await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer test-secret' } })).status).toBe(204);
    expect((await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer old-secret' } })).status).toBe(204);
    delete process.env.OPERATOR_TOKEN_PREVIOUS;
    expect((await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer old-secret' } })).status).toBe(401);
    expect(calls).toBe(2);
    process.env.OPERATOR_TOKEN_PREVIOUS = 'old-secret';
    delete process.env.OPERATOR_TOKEN;
    expect((await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer old-secret' } })).status).toBe(401);
    expect(calls).toBe(2);
  } finally { server.close(); delete process.env.OPERATOR_TOKEN; delete process.env.OPERATOR_TOKEN_PREVIOUS; }
});

import { expect, test } from 'bun:test';
import express from 'express';
import { dashboardAuth } from '../src/adapters/http/webserver/dashboard-auth';

test('dashboard and API require separate internal credentials', async () => {
  process.env.DASHBOARD_USER = 'operator';
  process.env.DASHBOARD_PASSWORD = 'dashboard-test-password';
  const app = express();
  app.use('/admin/queues', dashboardAuth, (_req, res) => res.send('ok'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No port');
    const url = `http://127.0.0.1:${address.port}/admin/queues`;
    for (const path of ['', '/api/queues', '/static/main.js']) {
      const response = await fetch(url + path);
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toContain('Basic');
      const auth = 'Basic ' + btoa('operator:dashboard-test-password');
      expect((await fetch(url + path, { headers: { authorization: auth } })).status).toBe(200);
    }
    expect((await fetch(url, { headers: { authorization: 'Basic ' + btoa('operator:wrong') } })).status).toBe(401);
    expect((await fetch(url + '/api/queues/transcode.jobs/clean', { method: 'POST', headers: { authorization: 'Basic ' + btoa('operator:dashboard-test-password') } })).status).toBe(405);
    delete process.env.DASHBOARD_PASSWORD;
    expect((await fetch(url, { headers: { authorization: 'Basic ' + btoa('operator:dashboard-test-password') } })).status).toBe(401);
  } finally { server.close(); delete process.env.DASHBOARD_USER; delete process.env.DASHBOARD_PASSWORD; }
});

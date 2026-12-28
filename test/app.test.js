'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createApp } = require('../server');

async function setup(t, spawn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multistream-test-'));
  const file = path.join(dir, 'data', 'destinations.json');
  const app = createApp({ port: 0, rtmpPort: 1935, file, spawn });
  app.listen();
  await once(app.server, 'listening');
  t.after(async () => {
    app.close();
    await once(app.server, 'close');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  async function request(route, body, headers = {}) {
    const response = await fetch(base + route, body === undefined ? { headers } : {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body)
    });
    return { status: response.status, data: await response.json() };
  }
  return { app, file, request };
}

function fakeSpawn(calls) {
  return (program, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => { queueMicrotask(() => child.emit('close', null)); return true; };
    calls.push({ program, args, options, child });
    return child;
  };
}

test('destinations persist without exposing keys and validate input', async t => {
  const { file, request } = await setup(t);
  const secret = 'secret-key';
  const added = await request('/api/destinations', { name: 'Test', url: 'rtmps://example.com/live/', key: secret });
  assert.equal(added.status, 200);
  assert.equal(JSON.stringify(added.data).includes(secret), false);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[0].key, secret);
  assert.equal((await request('/api/status')).data.destinations.length, 1);
  assert.equal((await request('/api/destinations', { name: 'Bad', url: 'http://example.com', key: secret })).status, 400);
  assert.equal((await request('/api/destinations', { name: 'Bad', url: 'rtmp://user:pass@example.com', key: secret })).status, 400);
  assert.equal((await request('/api/destinations/delete', { id: added.data.destinations[0].id })).status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), []);
});

test('relay tracks progress, disallows edits while active and stops cleanly', async t => {
  const calls = [];
  const { request } = await setup(t, fakeSpawn(calls));
  assert.equal((await request('/api/start', {})).status, 400);
  await request('/api/destinations', { name: 'One', url: 'rtmp://example.com/live', key: 'key-One' });
  await request('/api/destinations', { name: 'Two', url: 'rtmp://example.com/live/?token=one', key: 'key-Two?auth=two' });
  const streamKey = (await request('/api/status')).data.streamKey;
  assert.match(streamKey, /^[a-zA-Z0-9_-]{32,128}$/);
  assert.equal((await request('/api/start', {})).data.state, 'waiting');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].args.includes(`rtmp://127.0.0.1:1935/live/${streamKey}`));
  assert.ok(calls[0].args.at(-1).includes('rtmp://example.com/live/key-One'));
  assert.ok(calls[0].args.at(-1).includes('rtmp://example.com/live/key-Two?auth=two&token=one'));
  assert.equal((await request('/api/destinations', { name: 'Three', url: 'rtmp://example.com', key: 'key' })).status, 400);
  calls[0].child.stdout.write('frame=1\nprogress=continue\n');
  assert.equal((await request('/api/status')).data.state, 'live');
  await request('/api/stop', {});
  assert.equal((await request('/api/status')).data.state, 'idle');
});

test('reports a failed destination without exposing FFmpeg diagnostics or keys', async t => {
  const calls = [];
  const { request } = await setup(t, fakeSpawn(calls));
  await request('/api/destinations', { name: 'Good', url: 'rtmp://example.com/live', key: 'secret-good' });
  await request('/api/destinations', { name: 'Bad', url: 'rtmps://example.com/live', key: 'secret-bad' });
  await request('/api/start', {});
  calls[0].child.stderr.write('[fifo @ 123] Error opening rtmps://example.com/live/secret-');
  calls[0].child.stderr.write('bad: connection refused\n');
  const status = (await request('/api/status')).data;
  assert.deepEqual(status.destinations.map(target => target.failed), [false, true]);
  assert.equal(JSON.stringify(status).includes('secret-bad'), false);
  assert.equal(status.state, 'waiting');
  await request('/api/stop', {});
  const restarted = (await request('/api/start', {})).data;
  assert.deepEqual(restarted.destinations.map(target => target.failed), [false, false]);
});

test('unexpected relay exit reports a generic error, without keys', async t => {
  const calls = [];
  const { request } = await setup(t, fakeSpawn(calls));
  await request('/api/destinations', { name: 'Test', url: 'rtmp://example.com/live', key: 'private-secret' });
  await request('/api/start', {});
  calls[0].child.emit('close', 1);
  const result = await request('/api/status');
  assert.equal(result.data.state, 'error');
  assert.equal(JSON.stringify(result.data).includes('private-secret'), false);
});

test('rejects hostile origins and hostnames, while allowing SSH local port remapping', async t => {
  const { app, request } = await setup(t);
  assert.equal((await request('/api/status', undefined, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await request('/api/start', {}, { origin: 'https://evil.example' })).status, 403);
  const port = app.server.address().port;
  const raw = host => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/api/status', headers: { host } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(await raw('evil.example'), 403);
  assert.equal(await raw('127.0.0.1:43210'), 200);
});

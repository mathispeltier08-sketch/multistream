'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { PassThrough } = require('node:stream');
const https = require('node:https');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');
const { createLocal } = require('../local');
const { createRemote } = require('../remote');
const { relayIdentity } = require('../identity');

const password = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';

test('secure single-port relay requires the password and pinned certificate and carries the stream', { timeout: 30000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multistream-secure-'));
  const echo = net.createServer(socket => socket.pipe(socket));
  echo.listen(0, '127.0.0.1');
  await once(echo, 'listening');
  const children = [];
  const relay = createApp({
    port: 0, publicMode: true, password, rtmpPort: echo.address().port,
    file: path.join(dir, 'destinations.json'), identityDirectory: dir,
    spawn: (_program, args) => {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.kill = () => { queueMicrotask(() => child.emit('close', null)); return true; };
      child.args = args;
      children.push(child);
      return child;
    }
  });
  relay.listen();
  await once(relay.server, 'listening');
  let requests = 0;
  relay.apiServer.on('request', () => { requests++; });
  const local = createLocal({ port: 0, remote: createRemote({ localPort: 0 }) });
  local.listen();
  await once(local.server, 'listening');
  t.after(async () => {
    local.close();
    relay.close();
    echo.close();
    await Promise.all([once(local.server, 'close'), once(relay.server, 'close'), once(echo, 'close')]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const certificate = fs.readFileSync(path.join(dir, 'relay-cert.pem'), 'utf8');
  const address = `127.0.0.1:${relay.server.address().port}`;
  const localUrl = `http://127.0.0.1:${local.server.address().port}`;
  async function post(route, body) {
    const response = await fetch(localUrl + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    return { status: response.status, data: await response.json() };
  }
  const unauthenticated = await new Promise((resolve, reject) => {
    https.get({
      hostname: '127.0.0.1', port: relay.server.address().port, path: '/api/status',
      ca: certificate, checkServerIdentity: () => undefined
    }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject);
  });
  assert.equal(unauthenticated, 401);
  const other = relayIdentity(path.join(dir, 'other')).cert.toString();
  const beforeWrongCertificate = requests;
  assert.equal((await post('/api/relay', { address, certificate: other, password })).status, 400);
  assert.equal(requests, beforeWrongCertificate, 'credentials must not reach an untrusted server');
  assert.equal((await post('/api/relay', { address, certificate, password: 'wrong-password-abcdefghijklmnopqrstuvwxyz' })).status, 400);
  assert.equal((await post('/api/relay', { address, certificate, password })).status, 200);
  const status = await (await fetch(`${localUrl}/api/relay`)).json();
  assert.equal(status.connected, true);
  assert.match(status.streamKey, /^[a-zA-Z0-9_-]{32,128}$/);
  assert.equal(JSON.stringify(status).includes(password), false);
  assert.equal((await post('/api/destinations', { name: 'Test', url: 'rtmp://example.com/live', key: 'secret' })).status, 200);
  assert.equal((await post('/api/start', {})).data.state, 'waiting');
  assert.ok(children[0].args.includes(`rtmp://127.0.0.1:${relay.status().rtmpPort}/live/${status.streamKey}`));
  const secondClient = createRemote({ enableTunnel: false });
  await secondClient.configure({
    address, password, certificate,
    streamKey: 'second-client-generated-stream-key-012345'
  });
  assert.equal(secondClient.status().streamKey, status.streamKey);
  secondClient.close();
  const socket = net.createConnection({ host: '127.0.0.1', port: status.localRtmpPort });
  socket.on('error', () => {});
  await once(socket, 'connect');
  socket.write('test-stream');
  const [data] = await once(socket, 'data');
  assert.equal(data.toString(), 'test-stream');
  socket.destroy();
  await post('/api/stop', {});
  assert.equal(children.length, 1);
  const direct = net.createConnection({ host: '127.0.0.1', port: relay.server.address().port });
  direct.on('error', () => {});
  await once(direct, 'connect');
  direct.write(Buffer.from([0x03, 0x11, 0x22, 0x33]));
  const [directData] = await once(direct, 'data');
  assert.deepEqual(directData, Buffer.from([0x03, 0x11, 0x22, 0x33]));
  direct.destroy();
});

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { promisify } = require('node:util');
const { createApp } = require('../server');

async function freePort() {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return port;
}

test('relay starts when a loader imports the entrypoint without setting require.main', async () => {
  const port = await freePort();
  const server = path.join(__dirname, '..', 'server.js');
  const { stdout } = await promisify(execFile)(process.execPath, [
    '-e', 'require(process.argv[1]); setTimeout(() => process.exit(0), 500)', server
  ], { env: { ...process.env, RELAY_PORT: String(port) }, timeout: 5000 });
  assert.match(stdout, new RegExp(`Relais : http://127\\.0\\.0\\.1:${port}`));
});

test('local CLI connects with address, password and certificate', { timeout: 15000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multistream-cli-'));
  const password = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
  const spawned = [];
  const relay = createApp({
    port: 0, publicMode: true, password, identityDirectory: dir, file: path.join(dir, 'destinations.json'),
    spawn: (program, args, options) => {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.kill = () => { queueMicrotask(() => child.emit('close', null)); return true; };
      spawned.push({ program, args, options, child });
      return child;
    }
  });
  relay.listen();
  await once(relay.server, 'listening');
  const localPort = await freePort();
  const child = spawn(process.execPath, [
    path.join(__dirname, '..', 'local.js'), '--address', `127.0.0.1:${relay.server.address().port}`,
    '--password', password, '--certificate', path.join(dir, 'relay-cert.pem')
  ], { env: { ...process.env, PORT: String(localPort) }, stdio: 'ignore' });
  const childClosed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await childClosed;
    relay.close();
    await once(relay.server, 'close');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let status;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${localPort}/api/relay`, { signal: AbortSignal.timeout(500) });
      status = await response.json();
      if (status.connected) break;
    } catch { /* Le processus peut encore démarrer. */ }
    if (child.exitCode !== null) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(status?.connected, true);
  assert.equal(status.localRtmpPort, null);
  assert.match(status.streamKey, /^[a-zA-Z0-9_-]{32,128}$/);
  assert.equal(JSON.stringify(status).includes(password), false);
  async function post(route, body) {
    const response = await fetch(`http://127.0.0.1:${localPort}${route}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    return { status: response.status, data: await response.json() };
  }
  assert.equal((await post('/api/destinations', { name: 'Test', url: 'rtmp://example.com/live', key: 'secret' })).status, 200);
  assert.equal((await post('/api/start', {})).status, 200);
  assert.ok(spawned[0].args.includes(`rtmp://127.0.0.1:${relay.status().rtmpPort}/live/${status.streamKey}`));
});

test('local CLI rejects incomplete arguments without displaying the password', async () => {
  const password = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
  await assert.rejects(promisify(execFile)(process.execPath, [
    path.join(__dirname, '..', 'local.js'), '--address', '127.0.0.1:33277', '--password', password
  ]), error => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /Impossible de démarrer/);
    assert.equal(`${error.stdout}${error.stderr}`.includes(password), false);
    return true;
  });
});

test('stream preparation starts the direct OBS relay without starting the web studio', { timeout: 15000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multistream-direct-'));
  const password = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
  const spawned = [];
  fs.writeFileSync(path.join(dir, 'destinations.json'), JSON.stringify([{
    id: '00000000-0000-4000-8000-000000000001', name: 'Test',
    url: 'rtmp://example.com/live', key: 'secret'
  }]));
  const relay = createApp({
    port: 0, publicMode: true, password, identityDirectory: dir, file: path.join(dir, 'destinations.json'),
    spawn: (program, args, options) => {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.kill = () => { queueMicrotask(() => child.emit('close', null)); return true; };
      spawned.push({ program, args, options, child });
      return child;
    }
  });
  relay.listen();
  await once(relay.server, 'listening');
  t.after(async () => {
    relay.close();
    await once(relay.server, 'close');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { stdout } = await promisify(execFile)(process.execPath, [
    path.join(__dirname, '..', 'prepare-stream.js'),
    '--address', `127.0.0.1:${relay.server.address().port}`,
    '--password', password,
    '--certificate', path.join(dir, 'relay-cert.pem')
  ], { timeout: 10000 });
  const key = stdout.match(/Clé OBS : ([A-Za-z0-9_-]{32,128})/);
  assert.ok(key);
  assert.match(stdout, new RegExp(`Serveur OBS : rtmp://127\\.0\\.0\\.1:${relay.server.address().port}/live`));
  assert.equal(stdout.includes(password), false);
  assert.ok(spawned[0].args.includes(`rtmp://127.0.0.1:${relay.status().rtmpPort}/live/${key[1]}`));
});

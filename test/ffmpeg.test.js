'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const tls = require('node:tls');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');
const { createRemote } = require('../remote');

const ffmpeg = process.env.FFMPEG_TEST_PATH;

async function freePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('real FFmpeg keeps RTMP and RTMPS outputs running when another RTMPS destination fails', { skip: !ffmpeg, timeout: 60000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multistream-ffmpeg-'));
  const ports = new Set();
  while (ports.size < 5) ports.add(await freePort());
  const [relayInput, first, second, securePort, unavailable] = [...ports];
  const children = [];
  let diagnostics = '';
  const password = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
  const app = createApp({
    port: 0, publicMode: true, password, rtmpPort: relayInput, ffmpeg,
    file: path.join(dir, 'destinations.json'), identityDirectory: dir,
    spawn: (program, args, options) => {
      const output = args.at(-1);
      // The local TLS proxy uses a self-signed test certificate.
      args[args.length - 1] = output.replace(`[f=flv:onfail=ignore]rtmps://127.0.0.1:${securePort}/live/key`,
        `[f=flv:onfail=ignore:tls_verify=0]rtmps://127.0.0.1:${securePort}/live/key`);
      const child = spawn(program, args, options);
      child.stderr.on('data', chunk => { diagnostics += chunk; });
      return child;
    }
  });
  app.listen();
  await once(app.server, 'listening');
  const remote = createRemote({ localPort: 0 });
  const sockets = new Set();
  const secureProxy = tls.createServer({
    key: fs.readFileSync(path.join(dir, 'relay-key.pem')),
    cert: fs.readFileSync(path.join(dir, 'relay-cert.pem'))
  }, socket => {
    const upstream = net.connect(second, '127.0.0.1');
    sockets.add(socket);
    sockets.add(upstream);
    socket.on('error', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
    socket.on('close', () => { sockets.delete(socket); upstream.destroy(); });
    upstream.on('close', () => { sockets.delete(upstream); socket.destroy(); });
    socket.pipe(upstream).pipe(socket);
  });
  secureProxy.on('tlsClientError', () => {});
  secureProxy.listen(securePort, '127.0.0.1');
  await once(secureProxy, 'listening');
  t.after(async () => {
    remote.close();
    app.close();
    for (const socket of sockets) socket.destroy();
    secureProxy.close();
    for (const child of children) if (child.exitCode === null) child.kill();
    await once(app.server, 'close');
    await Promise.all(children.map(child => child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve() : once(child, 'close')));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await remote.configure({
    address: `127.0.0.1:${app.server.address().port}`, password,
    certificate: fs.readFileSync(path.join(dir, 'relay-cert.pem'), 'utf8')
  });
  const streamKey = remote.status().streamKey;
  assert.match(streamKey, /^[a-zA-Z0-9_-]{32,128}$/);
  async function post(route, body) {
    const response = await remote.call('POST', route, body);
    assert.equal(response.status, 200, response.data.error);
  }
  for (const [index, port] of [first, second].entries()) {
    const output = path.join(dir, `${index}.flv`);
    const receiver = spawn(ffmpeg, ['-y', '-loglevel', 'error', '-listen', '1', '-i',
      `rtmp://127.0.0.1:${port}/live/key`, '-c', 'copy', '-flush_packets', '1', '-f', 'flv', output], { stdio: 'ignore' });
    children.push(receiver);
    const url = index === 0 ? `rtmp://127.0.0.1:${port}/live` : `rtmps://127.0.0.1:${securePort}/live`;
    await post('/api/destinations', { name: `Destination ${index}`, url, key: 'key' });
  }
  await post('/api/destinations', { name: 'Unavailable', url: `rtmps://127.0.0.1:${unavailable}/live`, key: 'secret|key' });
  await new Promise(resolve => setTimeout(resolve, 600));
  await post('/api/start', {});
  await new Promise(resolve => setTimeout(resolve, 600));
  const sender = spawn(ffmpeg, ['-loglevel', 'error', '-re', '-f', 'lavfi', '-i',
    'testsrc=size=160x90:rate=10', '-t', '24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-f', 'flv', `rtmp://127.0.0.1:${app.server.address().port}/live/${streamKey}`], { stdio: 'ignore' });
  children.push(sender);
  const senderClosed = once(sender, 'close');
  let live = false;
  for (let attempt = 0; attempt < 180; attempt++) {
    if (app.status().state === 'live') { live = true; break; }
    if (sender.exitCode !== null) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(live, true, 'relay did not report live progress');
  for (let attempt = 0; attempt < 50 && !app.status().destinations[2].failed; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(app.status().destinations[2].failed, true, 'failed RTMPS destination was not reported');
  for (let attempt = 0; attempt < 30 && sockets.size === 0; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(sockets.size > 0, 'RTMPS destination did not connect');
  await new Promise(resolve => setTimeout(resolve, 1000));
  for (const socket of sockets) socket.destroy();
  for (let attempt = 0; attempt < 60 && !app.status().destinations[1].failed; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(app.status().destinations[1].failed, true, 'disconnected RTMPS destination was not reported');
  assert.equal(app.status().state, 'live');
  const survivingOutput = path.join(dir, '0.flv');
  const sizeAfterFailure = fs.statSync(survivingOutput).size;
  await new Promise(resolve => setTimeout(resolve, 2000));
  assert.ok(fs.statSync(survivingOutput).size > sizeAfterFailure, 'healthy output stopped receiving data');
  const [senderCode] = await senderClosed;
  assert.equal(senderCode, 0, 'synthetic OBS sender failed');
  await Promise.all(children.slice(0, 2).map(child => child.exitCode !== null
    ? Promise.resolve() : once(child, 'close')));
  for (const index of [0, 1]) assert.ok(fs.existsSync(path.join(dir, `${index}.flv`)), diagnostics);
  for (const index of [0, 1]) assert.ok(fs.statSync(path.join(dir, `${index}.flv`)).size > 1000);
});

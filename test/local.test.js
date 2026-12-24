'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLocal } = require('../local');
const { createApp } = require('../server');

test('local studio serves the interface and proxies relay controls without exposing the interface on the relay', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multistream-local-'));
  const relay = createApp({ port: 0, file: path.join(dir, 'destinations.json') });
  relay.listen();
  await once(relay.server, 'listening');
  const local = createLocal({ port: 0, relayPort: relay.server.address().port });
  local.listen();
  await once(local.server, 'listening');
  t.after(async () => {
    local.close();
    relay.close();
    await Promise.all([once(local.server, 'close'), once(relay.server, 'close')]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${local.server.address().port}`;
  const page = await fetch(base);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Chat groupé/);
  assert.match(html, /obs-key/);
  assert.doesNotMatch(html, /relay-form|Mot de passe du relais|Certificat public du relais/);
  const script = await (await fetch(`${base}/app.js`)).text();
  assert.doesNotMatch(script, /relay-form|relay-notice/);
  const remotePage = await fetch(`http://127.0.0.1:${relay.server.address().port}/`);
  assert.equal(remotePage.status, 404);
  const added = await fetch(`${base}/api/destinations`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'TikTok', url: 'rtmps://example.com/live', key: 'secret' })
  });
  assert.equal(added.status, 200);
  assert.equal((await added.json()).destinations[0].name, 'TikTok');
  assert.equal((await fetch(`${base}/api/status`)).status, 200);
  assert.equal((await fetch(`${base}/api/platforms`, { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await fetch(`${base}/api/platforms`)).status, 200);
});

test('a failed secure connection never falls back to the legacy relay', async t => {
  let legacyCalls = 0;
  const remote = {
    configure: async () => { throw new Error('Certificat incorrect.'); },
    isConfigured: () => false,
    status: () => ({ connected: false }),
    close: () => {}
  };
  const local = createLocal({ port: 0, remote, fetch: async () => { legacyCalls++; throw new Error('unexpected'); } });
  local.listen();
  await once(local.server, 'listening');
  t.after(async () => { local.close(); await once(local.server, 'close'); });
  const base = `http://127.0.0.1:${local.server.address().port}`;
  const response = await fetch(`${base}/api/relay`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  });
  assert.equal(response.status, 400);
  assert.equal((await fetch(`${base}/api/status`)).status, 503);
  assert.equal(legacyCalls, 0);
});

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');
const path = require('node:path');
const { promisify } = require('node:util');

test('relay starts when a loader imports the entrypoint without setting require.main', async () => {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const server = path.join(__dirname, '..', 'server.js');
  const { stdout } = await promisify(execFile)(process.execPath, [
    '-e', 'require(process.argv[1]); setTimeout(() => process.exit(0), 500)', server
  ], { env: { ...process.env, RELAY_PORT: String(port) }, timeout: 5000 });
  assert.match(stdout, new RegExp(`Relais : http://127\\.0\\.0\\.1:${port}`));
});

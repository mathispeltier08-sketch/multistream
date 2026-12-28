'use strict';

const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { relayIdentity } = require('./identity');

const ROOT = __dirname;
const MAX_BODY = 16 * 1024;
const MAX_DESTINATIONS = 16;

function port(value, fallback) {
  const result = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(result) || result < 1 || result > 65535) {
    throw new Error('Port invalide.');
  }
  return result;
}

function validateDestination(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      typeof input.name !== 'string' || typeof input.url !== 'string' ||
      typeof input.key !== 'string') throw new Error('Champs invalides.');
  const name = input.name.trim();
  const url = input.url.trim();
  const key = input.key.trim();
  if (!name || name.length > 80 || !url || url.length > 2048 ||
      !key || key.length > 1024 || /[\x00-\x20\x7f]/.test(url + key)) {
    throw new Error('Nom, URL ou clé invalide.');
  }
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('URL RTMP invalide.'); }
  if (!['rtmp:', 'rtmps:'].includes(parsed.protocol) || !parsed.hostname ||
      parsed.username || parsed.password || url.includes('#') || key.includes('#')) {
    throw new Error('Utilisez une URL RTMP/RTMPS sans identifiants ni fragment.');
  }
  return { id: randomUUID(), name, url, key };
}

function outputUrl(target) {
  const queryIndex = target.url.indexOf('?');
  const base = (queryIndex < 0 ? target.url : target.url.slice(0, queryIndex)).replace(/\/+$/, '');
  const query = queryIndex < 0 ? '' : target.url.slice(queryIndex + 1);
  return `${base}/${target.key}${query ? `${target.key.includes('?') ? '&' : '?'}${query}` : ''}`;
}

function teeUrl(target) {
  return `[f=flv:onfail=ignore]${outputUrl(target).replace(/[\\'|]/g, '\\$&')}`;
}

function load(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const data = JSON.parse(raw);
  if (!Array.isArray(data) || data.length > MAX_DESTINATIONS) throw new Error('Configuration invalide.');
  const ids = new Set();
  for (const item of data) {
    validateDestination(item);
    if (typeof item.id !== 'string' || !/^[0-9a-f-]{36}$/.test(item.id) || ids.has(item.id)) {
      throw new Error('Configuration invalide.');
    }
    ids.add(item.id);
  }
  return data;
}

function save(file, destinations) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(destinations, null, 2), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

function loadOrCreateStreamKey(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    const streamKey = fs.readFileSync(file, 'utf8').trim();
    if (!/^[a-zA-Z0-9_-]{32,128}$/.test(streamKey)) throw new Error('Clé OBS persistante invalide.');
    return streamKey;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const streamKey = randomBytes(32).toString('base64url');
  try {
    fs.writeFileSync(file, `${streamKey}\n`, { mode: 0o600, flag: 'wx' });
    return streamKey;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (!/^[a-zA-Z0-9_-]{32,128}$/.test(existing)) throw new Error('Clé OBS persistante invalide.');
    return existing;
  }
}

function createApp(options = {}) {
  const webPort = options.port ?? port(process.env.RELAY_PORT, 3001);
  const rtmpPort = options.rtmpPort ?? port(process.env.RTMP_PORT, 1935);
  const file = options.file ?? path.join(ROOT, 'data', 'destinations.json');
  const spawnProcess = options.spawn ?? spawn;
  const ffmpeg = options.ffmpeg ?? process.env.FFMPEG_PATH ?? 'ffmpeg';
  const publicMode = options.publicMode ?? false;
  const password = options.password;
  if (publicMode && (typeof password !== 'string' || !/^[a-zA-Z0-9_-]{32,128}$/.test(password))) {
    throw new Error('Mot de passe invalide.');
  }
  const passwordBytes = publicMode ? Buffer.from(password) : null;
  let destinations = load(file);
  let child = null;
  const streamKey = loadOrCreateStreamKey(options.streamKeyFile ?? path.join(path.dirname(file), 'stream-key.txt'));
  let state = 'idle';
  let message = '';
  let stopping = false;
  let shuttingDown = false;
  let tunnel = null;
  let failedDestinations = new Set();

  function authorized(req) {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? Buffer.from(header.slice(7)) : Buffer.alloc(0);
    return token.length === passwordBytes.length && timingSafeEqual(token, passwordBytes);
  }

  function closeTunnel() {
    if (!tunnel) return;
    tunnel.client.destroy();
    tunnel.upstream.destroy();
    tunnel = null;
  }

  function status() {
    return {
      state, message, rtmpPort, streamKey,
      destinations: destinations.map(({ id, name }) => ({ id, name, failed: failedDestinations.has(id) }))
    };
  }

  function start() {
    if (child) throw new Error('Une session est déjà active.');
    if (!destinations.length) throw new Error('Ajoutez au moins une destination.');
    const outputs = destinations.slice();
    const args = ['-hide_banner', '-loglevel', 'warning', '-nostdin', '-progress', 'pipe:1',
      '-listen', '1', '-i', `rtmp://127.0.0.1:${rtmpPort}/live/${streamKey}`,
      '-map', '0:v:0?', '-map', '0:a:0?', '-c', 'copy', '-flags', '+global_header',
      '-f', 'tee', '-use_fifo', '1', '-fifo_options', 'drop_pkts_on_overflow=1:restart_with_keyframe=1',
      outputs.map(teeUrl).join('|')];
    state = 'waiting';
    message = '';
    stopping = false;
    failedDestinations = new Set();
    try {
      child = spawnProcess(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch {
      state = 'error';
      message = 'Impossible de lancer FFmpeg. Vérifiez son installation.';
      return;
    }
    const process = child;
    let pending = '';
    process.stdout.on('data', chunk => {
      pending = (pending + chunk.toString()).slice(-4096);
      if (/(?:^|\n)progress=continue(?:\r?\n|$)/.test(pending)) {
        if (child === process && !stopping) state = 'live';
        pending = '';
      }
    });
    let errors = '';
    process.stderr.on('data', chunk => {
      errors += chunk.toString();
      const lines = errors.split(/\r?\n/);
      errors = lines.pop().slice(-8192);
      for (const line of lines) {
        const match = /^\[tee @ [^\]]+\] Slave muxer #(\d+) failed:/.exec(line);
        const opening = /^\[fifo @ [^\]]+\] Error opening (.*): /.exec(line);
        const matches = opening ? outputs.filter(target => outputUrl(target) === opening[1]) : [];
        const target = match ? outputs[Number(match[1])] : matches.length === 1 ? matches[0] : null;
        if (target && child === process) failedDestinations.add(target.id);
      }
    });
    process.on('error', () => {
      if (child !== process) return;
      state = 'error';
      message = 'Impossible de lancer FFmpeg. Vérifiez son installation.';
    });
    process.on('close', (code) => {
      if (child !== process) return;
      child = null;
      if (stopping || shuttingDown) {
        state = 'idle';
        message = '';
      } else {
        if (publicMode && code === 0) {
          state = 'idle';
          message = 'OBS déconnecté. Le relais se prépare à nouveau.';
          const retry = setTimeout(() => {
            if (!child && !shuttingDown && !stopping) start();
          }, 500);
          retry.unref();
        } else {
          state = 'error';
          message = 'FFmpeg s’est arrêté. Vérifiez OBS, les destinations, le réseau et le port RTMP.';
        }
      }
      stopping = false;
    });
  }

  function stop() {
    closeTunnel();
    if (!child) { state = 'idle'; message = ''; return; }
    stopping = true;
    state = 'stopping';
    if (!child.kill()) {
      stopping = false;
      state = 'error';
      message = 'Impossible d’arrêter FFmpeg.';
    }
  }

  function json(res, code, body) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(body));
  }

  const handler = async (req, res) => {
    if (publicMode) {
      if (req.headers.origin || !authorized(req)) return json(res, 401, { error: 'Accès refusé.' });
    } else {
      if (!/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(req.headers.host || '')) {
        return json(res, 403, { error: 'Hôte non autorisé.' });
      }
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
        return json(res, 403, { error: 'Origine non autorisée.' });
      }
    }
    res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      if (req.method === 'GET' && pathname === '/api/status') return json(res, 200, status());
      if (req.method !== 'POST' || !pathname.startsWith('/api/')) return json(res, 404, { error: 'Introuvable.' });
      if (!req.headers['content-type'] || req.headers['content-type'].split(';')[0].trim().toLowerCase() !== 'application/json') {
        return json(res, 415, { error: 'JSON requis.' });
      }
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (Buffer.byteLength(raw) > MAX_BODY) return json(res, 413, { error: 'Requête trop volumineuse.' });
      }
      let body;
      try { body = JSON.parse(raw); } catch { return json(res, 400, { error: 'JSON invalide.' }); }
      if (pathname === '/api/start') start();
      else if (pathname === '/api/stop') stop();
      else if (pathname === '/api/destinations') {
        if (child) throw new Error('Arrêtez la session avant de modifier les destinations.');
        if (destinations.length >= MAX_DESTINATIONS) throw new Error('Maximum de destinations atteint.');
        const next = [...destinations, validateDestination(body)];
        save(file, next);
        destinations = next;
      } else if (pathname === '/api/destinations/delete') {
        if (child) throw new Error('Arrêtez la session avant de modifier les destinations.');
        if (!body || typeof body.id !== 'string' || !destinations.some(item => item.id === body.id)) {
          throw new Error('Destination introuvable.');
        }
        const next = destinations.filter(item => item.id !== body.id);
        save(file, next);
        destinations = next;
      } else return json(res, 404, { error: 'Introuvable.' });
      return json(res, 200, status());
    } catch (error) {
      if (error.code) return json(res, 500, { error: 'Erreur locale. Vérifiez les permissions et la configuration.' });
      return json(res, 400, { error: error.message });
    }
  };
  const apiServer = publicMode
    ? https.createServer(options.identity ?? relayIdentity(options.identityDirectory ?? path.join(ROOT, 'data')), handler)
    : http.createServer(handler);
  if (publicMode) apiServer.on('connect', (req, client, head) => {
    if (req.url !== '/stream' || req.headers.origin || !authorized(req)) {
      client.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    if (!child || stopping || tunnel) {
      client.end('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n');
      return;
    }
    client.pause();
    const upstream = net.createConnection({ host: '127.0.0.1', port: rtmpPort });
    const current = { client, upstream };
    tunnel = current;
    let connected = false;
    upstream.on('connect', () => {
      connected = true;
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
      client.resume();
    });
    upstream.on('error', () => {
      if (!connected) client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      else client.destroy();
    });
    client.on('error', () => upstream.destroy());
    client.on('close', () => { upstream.destroy(); if (tunnel === current) tunnel = null; });
    upstream.on('close', () => { if (connected) client.destroy(); if (tunnel === current) tunnel = null; });
  });
  const server = publicMode ? net.createServer(client => {
    client.once('data', first => {
      client.pause();
      const targetPort = first[0] === 0x16 ? apiServer.address()?.port
        : first[0] === 0x03 ? rtmpPort : undefined;
      if (!targetPort) return client.destroy();
      const upstream = net.createConnection({ host: '127.0.0.1', port: targetPort });
      upstream.once('connect', () => {
        upstream.write(first);
        client.pipe(upstream);
        upstream.pipe(client);
        client.resume();
      });
      client.on('error', () => upstream.destroy());
      client.on('close', () => upstream.destroy());
      upstream.on('error', () => client.destroy());
      upstream.on('close', () => client.destroy());
    });
  }) : apiServer;
  if (publicMode) apiServer.on('error', error => server.emit('error', error));
  if (publicMode) server.once('listening', () => {
    if (destinations.length) start();
  });
  return {
    server, apiServer, status,
    listen: () => {
      if (!publicMode) return server.listen(webPort, '127.0.0.1');
      apiServer.listen(0, '127.0.0.1', () => server.listen(webPort, '0.0.0.0'));
      return server;
    },
    close: () => {
      shuttingDown = true;
      closeTunnel();
      if (child) child.kill();
      server.close();
      if (publicMode) apiServer.close();
    }
  };
}

if (require.main === module || (process.argv[1] && path.resolve(process.argv[1]) === __filename)) {
  try {
    const args = process.argv.slice(2);
    let publicPort;
    let password;
    for (let index = 0; index < args.length; index += 2) {
      if (args[index] === '--port' && publicPort === undefined) publicPort = args[index + 1];
      else if (args[index] === '--password' && password === undefined) password = args[index + 1];
      else throw new Error('Arguments invalides.');
    }
    if (args.length && (!publicPort || !password)) throw new Error('Arguments invalides.');
    const app = args.length
      ? createApp({ publicMode: true, port: port(publicPort), password })
      : createApp();
    app.server.on('error', () => {
      console.error('Impossible de démarrer le serveur relais. Vérifiez le port et les permissions.');
      process.exitCode = 1;
    });
    app.listen();
    app.server.on('listening', () => console.log(args.length
      ? `API HTTPS et entrée RTMP actives sur le port ${app.server.address().port}. Clé OBS persistante : ${app.status().streamKey}`
      : `Relais : http://127.0.0.1:${app.server.address().port}`));
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.close());
  } catch {
    console.error('Impossible de démarrer : configuration, certificat, port ou mot de passe invalide.');
    process.exitCode = 1;
  }
}

module.exports = { createApp };

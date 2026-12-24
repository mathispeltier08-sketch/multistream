'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');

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
      parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Utilisez une URL RTMP/RTMPS sans identifiants, paramètres ni fragment.');
  }
  return { id: randomUUID(), name, url: url.replace(/\/+$/, ''), key };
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

function createApp(options = {}) {
  const webPort = options.port ?? port(process.env.PORT, 3000);
  const rtmpPort = options.rtmpPort ?? port(process.env.RTMP_PORT, 1935);
  const file = options.file ?? path.join(ROOT, 'data', 'destinations.json');
  const spawnProcess = options.spawn ?? spawn;
  const ffmpeg = options.ffmpeg ?? process.env.FFMPEG_PATH ?? 'ffmpeg';
  let destinations = load(file);
  let child = null;
  let state = 'idle';
  let message = '';
  let stopping = false;
  let shuttingDown = false;

  function status() {
    return {
      state, message, rtmpPort,
      destinations: destinations.map(({ id, name }) => ({ id, name }))
    };
  }

  function start() {
    if (child) throw new Error('Une session est déjà active.');
    if (!destinations.length) throw new Error('Ajoutez au moins une destination.');
    const args = ['-hide_banner', '-loglevel', 'quiet', '-nostdin', '-progress', 'pipe:1',
      '-listen', '1', '-i', `rtmp://127.0.0.1:${rtmpPort}/live/stream`];
    for (const target of destinations) {
      args.push('-map', '0:v:0?', '-map', '0:a:0?', '-c', 'copy', '-f', 'flv',
        `${target.url}/${target.key}`);
    }
    state = 'waiting';
    message = '';
    stopping = false;
    try {
      child = spawnProcess(ffmpeg, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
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
        state = 'error';
        message = code === 0
          ? 'Le flux OBS est terminé. Redémarrez la session pour diffuser à nouveau.'
          : 'FFmpeg s’est arrêté. Vérifiez OBS, les destinations, le réseau et le port RTMP.';
      }
      stopping = false;
    });
  }

  function stop() {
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

  const server = http.createServer(async (req, res) => {
    if (!/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(req.headers.host || '')) {
      return json(res, 403, { error: 'Hôte non autorisé.' });
    }
    if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
      return json(res, 403, { error: 'Origine non autorisée.' });
    }
    res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      if (req.method === 'GET' && pathname === '/api/status') return json(res, 200, status());
      const assets = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] };
      if (req.method === 'GET' && assets[pathname]) {
        const [name, type] = assets[pathname];
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return res.end(fs.readFileSync(path.join(ROOT, 'public', name)));
      }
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
  });
  return {
    server, status,
    listen: () => server.listen(webPort, '127.0.0.1'),
    close: () => {
      shuttingDown = true;
      if (child) child.kill();
      server.close();
    }
  };
}

if (require.main === module) {
  try {
    const app = createApp();
    app.server.on('error', () => {
      console.error('Impossible de démarrer le serveur web. Vérifiez le port et les permissions.');
      process.exitCode = 1;
    });
    app.listen();
    app.server.on('listening', () => console.log(`Multistream : http://127.0.0.1:${app.server.address().port}`));
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.close());
  } catch {
    console.error('Impossible de démarrer : configuration ou port invalide.');
    process.exitCode = 1;
  }
}

module.exports = { createApp };

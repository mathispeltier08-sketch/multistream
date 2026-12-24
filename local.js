'use strict';

const http = require('node:http');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createPlatforms } = require('./platforms');
const { createRemote } = require('./remote');

function readPort(value, fallback) {
  const parsed = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) throw new Error('Port invalide.');
  return parsed;
}

function createLocal(options = {}) {
  const port = options.port ?? readPort(process.env.PORT, 3000);
  const relayPort = options.relayPort ?? readPort(process.env.RELAY_TUNNEL_PORT, 3001);
  const remote = options.remote ?? createRemote({
    localPort: options.localRtmpPort ?? readPort(process.env.LOCAL_RTMP_PORT, 1935),
    enableTunnel: options.enableTunnel ?? false
  });
  const generatedStreamKey = options.streamKey ?? randomBytes(32).toString('base64url');
  const streamKey = () => remote.status().streamKey || generatedStreamKey;
  let requireRemote = options.requireRemote ?? false;
  const platforms = options.platforms ?? createPlatforms();
  const relayFetch = options.fetch ?? fetch;
  const assets = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
    ['/style.css', ['style.css', 'text/css; charset=utf-8']]
  ]);
  const relayRoutes = new Set(['/api/status', '/api/start', '/api/stop', '/api/destinations', '/api/destinations/delete']);
  function json(res, code, body) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(body));
  }
  const server = http.createServer(async (req, res) => {
    if (!/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(req.headers.host || '')) return json(res, 403, { error: 'Hôte non autorisé.' });
    if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return json(res, 403, { error: 'Origine non autorisée.' });
    res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      if (req.method === 'GET' && assets.has(pathname)) {
        const [name, type] = assets.get(pathname);
        const content = fs.readFileSync(path.join(__dirname, 'public', name));
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return res.end(content);
      }
      if (req.method === 'GET' && pathname === '/api/platforms') return json(res, 200, platforms.status());
      if (req.method === 'GET' && pathname === '/api/relay') {
        const status = remote.status();
        return json(res, 200, {
          ...status, streamKey: streamKey(),
          ...(status.connected ? { rtmpUrl: `rtmp://${status.address}/live` } : {})
        });
      }
      let body;
      if (req.method === 'POST') {
        if ((req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          return json(res, 415, { error: 'JSON requis.' });
        }
        let raw = '';
        for await (const chunk of req) {
          raw += chunk;
          if (Buffer.byteLength(raw) > 16384) return json(res, 413, { error: 'Requête trop volumineuse.' });
        }
        try { body = JSON.parse(raw); } catch { return json(res, 400, { error: 'JSON invalide.' }); }
      }
      if (req.method === 'POST' && pathname === '/api/relay') {
        requireRemote = true;
        await remote.configure({ ...body, streamKey: generatedStreamKey });
        return json(res, 200, remote.status());
      }
      if (req.method === 'POST' && pathname.startsWith('/api/platforms/')) {
        if (!body || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { error: 'Requête invalide.' });
        if (pathname === '/api/platforms/connect') await platforms.connect(body.platform, body);
        else if (pathname === '/api/platforms/disconnect') {
          if (!['twitch', 'youtube'].includes(body.platform)) throw new Error('Plateforme inconnue.');
          platforms.disconnect(body.platform);
        } else if (pathname === '/api/platforms/youtube/refresh') await platforms.refreshYoutube();
        else if (pathname === '/api/platforms/youtube/select') platforms.selectYoutube(body.id);
        else if (pathname === '/api/platforms/title') return json(res, 200, { results: await platforms.setTitle(body.title, body.targets) });
        else return json(res, 404, { error: 'Introuvable.' });
        return json(res, 200, platforms.status());
      }
      if (!relayRoutes.has(pathname) || !((pathname === '/api/status' && req.method === 'GET') || (pathname !== '/api/status' && req.method === 'POST'))) {
        return json(res, 404, { error: 'Introuvable.' });
      }
      if (req.method === 'POST' && pathname === '/api/start') {
        if (remote.isConfigured()) {
          let configured;
          try { configured = await remote.call('POST', '/api/stream-key', { streamKey: streamKey() }); }
          catch (failure) { return json(res, 503, { error: failure.message }); }
          if (configured.status !== 200) {
            return json(res, 503, { error: configured.data.error || 'Le relais a refusé la clé OBS.' });
          }
        } else {
          if (requireRemote) return json(res, 503, { error: 'Relais sécurisé non connecté. Vérifiez sa configuration.' });
          let configured;
          try {
            configured = await relayFetch(`http://127.0.0.1:${relayPort}/api/stream-key`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ streamKey: streamKey() }), signal: AbortSignal.timeout(10000)
            });
          } catch { return json(res, 503, { error: 'Impossible de transmettre la clé OBS au relais.' }); }
          if (!configured.ok) return json(res, 503, { error: 'Le relais a refusé la clé OBS.' });
        }
      }
      if (remote.isConfigured()) {
        let result;
        try { result = await remote.call(req.method, pathname, req.method === 'POST' ? body : undefined); }
        catch (failure) { return json(res, 503, { error: failure.message }); }
        if (result.status === 200) {
          result.data.rtmpUrl = `rtmp://${remote.status().address}/live`;
          result.data.streamKey = streamKey();
        }
        return json(res, result.status, result.data);
      }
      if (requireRemote) return json(res, 503, { error: 'Relais sécurisé non connecté. Vérifiez sa configuration.' });
      let response;
      try {
        response = await relayFetch(`http://127.0.0.1:${relayPort}${pathname}`, {
          method: req.method,
          headers: req.method === 'POST' ? { 'Content-Type': 'application/json' } : {},
          body: req.method === 'POST' ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(10000)
        });
      } catch {
        return json(res, 503, { error: 'Relais inaccessible. Vérifiez le serveur distant et le mode de connexion.' });
      }
      let result;
      try { result = await response.json(); } catch { return json(res, 502, { error: 'Réponse du relais invalide.' }); }
      return json(res, response.status, result);
    } catch (error) {
      return json(res, 400, { error: error.code ? 'Erreur locale. Vérifiez la configuration.' : error.message });
    }
  });
  return {
    server, listen: () => server.listen(port, '127.0.0.1'),
    configureRelay: input => remote.configure({ ...input, streamKey: generatedStreamKey }),
    close: () => { platforms.close(); remote.close(); server.close(); }
  };
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    const values = {};
    for (let index = 0; index < args.length; index += 2) {
      const name = args[index];
      if (!['--address', '--password', '--certificate'].includes(name) ||
          values[name] !== undefined || !args[index + 1]) throw new Error('Arguments invalides.');
      values[name] = args[index + 1];
    }
    let relay;
    if (args.length) {
      if (!values['--address'] || !values['--password'] || !values['--certificate']) throw new Error('Arguments incomplets.');
      relay = {
        address: values['--address'], password: values['--password'],
        certificate: fs.readFileSync(values['--certificate'], 'utf8')
      };
    }
    const app = createLocal({ requireRemote: !!relay });
    app.server.on('error', () => {
      console.error('Impossible de démarrer le studio local. Vérifiez le port et les permissions.');
      process.exitCode = 1;
    });
    app.listen();
    app.server.on('listening', () => {
      console.log(`Studio : http://localhost:${app.server.address().port}`);
      if (relay) app.configureRelay(relay)
        .then(() => console.log('Relais connecté. Clé OBS générée sur ce PC.'))
        .catch(error => console.error(`Connexion au relais impossible : ${error.code ? 'erreur locale.' : error.message}`));
    });
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.close());
  } catch {
    console.error('Impossible de démarrer : arguments, certificat ou port invalide.');
    process.exitCode = 1;
  }
}

module.exports = { createLocal };

'use strict';

const https = require('node:https');
const net = require('node:net');
const { X509Certificate, timingSafeEqual } = require('node:crypto');

function createRemote(options = {}) {
  const localPort = options.localPort ?? 1935;
  const enableTunnel = options.enableTunnel ?? true;
  let config = null;
  let listener = null;
  let connecting = false;
  let error = '';
  const streams = new Set();

  function settings(input) {
    if (!input || typeof input.address !== 'string' || typeof input.password !== 'string' ||
        typeof input.certificate !== 'string' || input.certificate.length > 10000 ||
        typeof input.streamKey !== 'string' || !/^[a-zA-Z0-9_-]{32,128}$/.test(input.streamKey) ||
        !/^[a-zA-Z0-9_-]{32,128}$/.test(input.password)) throw new Error('Adresse, certificat ou mot de passe invalide.');
    let url;
    let certificate;
    try {
      url = new URL(input.address.startsWith('https://') ? input.address : `https://${input.address}`);
      certificate = new X509Certificate(input.certificate);
    } catch { throw new Error('Adresse ou certificat invalide.'); }
    if (url.protocol !== 'https:' || !url.hostname || !url.port || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) throw new Error('Utilisez une adresse et un port HTTPS valides.');
    const pinned = certificate.raw;
    const agent = new https.Agent({
      ca: input.certificate,
      rejectUnauthorized: true,
      checkServerIdentity: (_hostname, presented) => {
        if (!presented.raw || pinned.length !== presented.raw.length || !timingSafeEqual(pinned, presented.raw)) {
          return new Error('Certificat du relais incorrect.');
        }
        return undefined;
      }
    });
    return {
      hostname: url.hostname, port: Number(url.port), address: url.host,
      password: input.password, streamKey: input.streamKey, agent
    };
  }

  function call(target, method, route, body) {
    return new Promise((resolve, reject) => {
      const request = https.request({
        hostname: target.hostname, port: target.port, method, path: route, agent: target.agent,
        headers: { Authorization: `Bearer ${target.password}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        timeout: 10000
      }, response => {
        let raw = '';
        response.on('data', chunk => {
          raw += chunk;
          if (Buffer.byteLength(raw) > 32768) request.destroy(new Error('Réponse trop volumineuse.'));
        });
        response.on('end', () => {
          try { resolve({ status: response.statusCode, data: JSON.parse(raw) }); }
          catch { reject(new Error('Réponse du relais invalide.')); }
        });
        response.on('error', () => reject(new Error('Réponse du relais interrompue.')));
      });
      request.on('timeout', () => request.destroy(new Error('Délai dépassé.')));
      request.on('error', () => reject(new Error('Connexion sécurisée impossible. Vérifiez l’adresse et le certificat.')));
      request.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  function attach(client) {
    if (!config) return client.destroy();
    const target = config;
    streams.add(client);
    client.on('close', () => streams.delete(client));
    client.on('error', () => {});
    client.pause();
    const request = https.request({
      hostname: target.hostname, port: target.port, method: 'CONNECT', path: '/stream', agent: target.agent,
      headers: { Authorization: `Bearer ${target.password}` }, timeout: 10000
    });
    request.on('connect', (response, upstream, head) => {
      if (response.statusCode !== 200) {
        error = 'Le relais a refusé le flux OBS. Vérifiez que le relais est démarré.';
        upstream.destroy();
        client.destroy();
        return;
      }
      error = '';
      request.setTimeout(0);
      upstream.on('error', () => client.destroy());
      client.on('close', () => upstream.destroy());
      upstream.on('close', () => client.destroy());
      if (head.length) client.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
      client.resume();
    });
    request.on('timeout', () => request.destroy(new Error('Délai dépassé.')));
    request.on('error', () => {
      error = 'Connexion sécurisée du flux OBS interrompue.';
      client.destroy();
    });
    client.on('close', () => request.destroy());
    request.end();
  }

  async function configure(input) {
    if (connecting || streams.size) throw new Error('Arrêtez le flux OBS avant de changer de relais.');
    connecting = true;
    let next;
    try {
      next = settings(input);
      const response = await call(next, 'GET', '/api/status');
      if (response.status !== 200) throw new Error('Accès au relais refusé. Vérifiez le mot de passe.');
      const active = ['waiting', 'live', 'stopping'].includes(response.data.state);
      if (active && typeof response.data.streamKey === 'string') next.streamKey = response.data.streamKey;
      else {
        const keyResponse = await call(next, 'POST', '/api/stream-key', { streamKey: next.streamKey });
        if (keyResponse.status !== 200) throw new Error(keyResponse.data.error || 'Le relais a refusé la clé OBS.');
      }
      if (enableTunnel && !listener) {
        const candidate = net.createServer(attach);
        await new Promise((resolve, reject) => {
          candidate.once('error', reject);
          candidate.listen(localPort, '127.0.0.1', () => {
            candidate.removeListener('error', reject);
            resolve();
          });
        });
        candidate.on('error', () => { error = 'Le port OBS local est inaccessible.'; });
        listener = candidate;
      }
      if (config) config.agent.destroy();
      config = next;
      error = '';
    } catch (failure) {
      error = failure.message;
      if (next) next.agent.destroy();
      if (failure.code === 'EADDRINUSE') throw new Error('Le port OBS local est déjà utilisé.');
      throw failure;
    } finally { connecting = false; }
  }

  function close() {
    for (const stream of streams) stream.destroy();
    if (listener) listener.close();
    if (config) config.agent.destroy();
    listener = null;
    config = null;
  }

  return {
    configure, close,
    isConfigured: () => !!config,
    status: () => ({
      connected: !!config, address: config?.address || '', error,
      localRtmpPort: enableTunnel ? listener?.address()?.port ?? localPort : null,
      streamKey: config?.streamKey || ''
    }),
    call: (method, route, body) => call(config, method, route, body)
  };
}

module.exports = { createRemote };

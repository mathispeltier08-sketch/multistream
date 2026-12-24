'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createPlatforms } = require('../platforms');

function response(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

test('Twitch verifies scopes, receives chat and updates title without exposing the token', async t => {
  const calls = [];
  const socket = new EventEmitter();
  socket.setEncoding = () => {};
  socket.write = value => { calls.push({ irc: value }); };
  socket.destroy = () => {};
  const platforms = createPlatforms({
    connectTls: () => socket,
    fetch: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).includes('/validate')) return response({ client_id: 'client', user_id: '123', login: 'streamer', scopes: ['chat:read', 'channel:manage:broadcast'], expires_in: 3600 });
      if (String(url).includes('/helix/channels')) return response(null, 204);
      throw new Error('unexpected request');
    }
  });
  t.after(() => platforms.close());
  await platforms.connect('twitch', { token: 'private-token', clientId: 'client', expiresIn: 3600 });
  socket.emit('secureConnect');
  socket.emit('data', ':tmi.twitch.tv 001 streamer :Welcome\r\n:alice!alice@host PRIVMSG #streamer :Bonjour !\r\n');
  assert.equal(platforms.status().twitch.chat, 'Chat connecté');
  assert.equal(platforms.status().messages[0].text, 'Bonjour !');
  assert.equal(JSON.stringify(platforms.status()).includes('private-token'), false);
  assert.deepEqual(await platforms.setTitle('Nouveau titre', ['twitch']), [{ platform: 'twitch', ok: true }]);
  const patch = calls.find(item => item.options?.method === 'PATCH');
  assert.equal(JSON.parse(patch.options.body).title, 'Nouveau titre');
  platforms.disconnect('twitch');
  assert.equal(platforms.status().twitch.connected, false);
});

test('Twitch rejects a token with insufficient scopes or wrong client', async () => {
  const platforms = createPlatforms({
    fetch: async () => response({ client_id: 'different', user_id: '123', login: 'streamer', scopes: ['chat:read'], expires_in: 3600 })
  });
  await assert.rejects(platforms.connect('twitch', { token: 'token', clientId: 'client', expiresIn: 3600 }), /insuffisantes/);
  assert.equal(platforms.status().twitch.connected, false);
  platforms.close();
});

test('YouTube selects a broadcast, combines chat and preserves video metadata on title update', async t => {
  const calls = [];
  const platforms = createPlatforms({
    fetch: async (url, options) => {
      const target = String(url);
      calls.push({ target, options });
      if (target.includes('/channels?')) return response({ items: [{ id: 'channel', snippet: { title: 'Ma chaîne' } }] });
      if (target.includes('/liveBroadcasts?')) return response({ items: [
        { id: 'video', snippet: { title: 'Ancien', liveChatId: 'chat' }, status: { lifeCycleStatus: 'live' } },
        { id: 'upcoming', snippet: { title: 'Autre' }, status: { lifeCycleStatus: 'ready' } }
      ] });
      if (target.includes('/liveChat/messages?')) return response({ items: [{ snippet: { displayMessage: 'Salut' }, authorDetails: { displayName: 'Bob' } }], nextPageToken: 'next', pollingIntervalMillis: 60000 });
      if (target.includes('/videos?') && options.method === 'PUT') return response({});
      if (target.includes('/videos?')) return response({ items: [{ snippet: { title: 'Ancien', categoryId: '20', description: 'description', tags: ['jeu'], defaultAudioLanguage: 'fr' } }] });
      throw new Error('unexpected request');
    }
  });
  t.after(() => platforms.close());
  await platforms.connect('youtube', { token: 'google-secret', clientId: 'client', expiresIn: 3600 });
  assert.equal(platforms.status().youtube.selected, '');
  assert.throws(() => platforms.selectYoutube('other'), /introuvable/);
  platforms.selectYoutube('video');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(platforms.status().messages[0].text, 'Salut');
  assert.equal(JSON.stringify(platforms.status()).includes('google-secret'), false);
  const results = await platforms.setTitle('Nouveau', ['twitch', 'youtube']);
  assert.equal(results[0].ok, false);
  assert.equal(results[1].ok, true);
  const update = JSON.parse(calls.find(item => item.options.method === 'PUT').options.body);
  assert.deepEqual(update.snippet, { title: 'Nouveau', categoryId: '20', description: 'description', tags: ['jeu'], defaultAudioLanguage: 'fr' });
  assert.equal(platforms.status().youtube.broadcasts[0].title, 'Nouveau');
});

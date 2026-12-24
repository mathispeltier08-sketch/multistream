'use strict';

const tls = require('node:tls');

function createPlatforms(options = {}) {
  const request = options.fetch ?? fetch;
  const connectTls = options.connectTls ?? tls.connect;
  const messages = [];
  let twitch = null;
  let youtube = null;

  function addMessage(platform, author, text) {
    messages.push({ platform, author: String(author).slice(0, 100), text: String(text).slice(0, 2000), time: new Date().toISOString() });
    if (messages.length > 200) messages.shift();
  }

  async function api(url, token, options = {}) {
    let response;
    try {
      response = await request(url, {
        ...options,
        headers: { Authorization: `Bearer ${token}`, ...options.headers },
        signal: AbortSignal.timeout(15000)
      });
    } catch {
      throw new Error('Connexion à la plateforme impossible.');
    }
    if (!response.ok) throw new Error(`La plateforme a refusé la requête (${response.status}). Vérifiez les autorisations et quotas.`);
    if (response.status === 204) return null;
    try { return await response.json(); } catch { throw new Error('Réponse de la plateforme invalide.'); }
  }

  function twitchChat(session) {
    if (twitch !== session) return;
    session.chat = 'Connexion au chat…';
    const socket = connectTls({ host: 'irc.chat.twitch.tv', port: 6697, servername: 'irc.chat.twitch.tv' });
    session.socket = socket;
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('secureConnect', () => {
      if (twitch !== session) return socket.destroy();
      socket.write(`PASS oauth:${session.token}\r\nNICK ${session.login}\r\nJOIN #${session.login}\r\n`);
    });
    socket.on('data', data => {
      buffer += data;
      if (buffer.length > 32768) { buffer = ''; socket.destroy(); return; }
      const lines = buffer.split('\r\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (line.startsWith('PING ')) socket.write(`PONG ${line.slice(5)}\r\n`);
        if (line.includes(' 001 ')) session.chat = 'Chat connecté';
        if (line.includes(' NOTICE ')) session.chat = 'Chat refusé par Twitch ; vérifiez le compte et ses autorisations.';
        const match = /^(?:@[^ ]+ )?:([^! ]+)![^ ]+ PRIVMSG #[^ ]+ :(.*)$/.exec(line);
        if (match) addMessage('Twitch', match[1], match[2]);
      }
    });
    socket.on('error', () => { if (twitch === session) session.chat = 'Connexion au chat Twitch interrompue.'; });
    socket.on('close', () => {
      if (twitch !== session) return;
      session.chat = 'Chat Twitch déconnecté ; nouvelle tentative…';
      session.timer = setTimeout(() => twitchChat(session), 5000);
    });
  }

  async function refreshBroadcasts(session) {
    const data = await api('https://www.googleapis.com/youtube/v3/liveBroadcasts?part=snippet%2Cstatus&mine=true&maxResults=50', session.token);
    if (!Array.isArray(data.items)) throw new Error('Réponse YouTube invalide.');
    session.broadcasts = data.items.filter(item => item.id && item.snippet && item.status &&
      ['live', 'liveStarting', 'ready', 'created', 'testing', 'testStarting'].includes(item.status.lifeCycleStatus))
      .map(item => ({ id: item.id, title: item.snippet.title, chatId: item.snippet.liveChatId || '', state: item.status.lifeCycleStatus }));
    if (session.selected && !session.broadcasts.some(item => item.id === session.selected)) session.selected = '';
    if (!session.selected && session.broadcasts.length === 1) session.selected = session.broadcasts[0].id;
  }

  function scheduleYoutube(session, delay) {
    clearTimeout(session.timer);
    if (youtube === session) session.timer = setTimeout(() => pollYoutube(session), delay);
  }

  async function pollYoutube(session) {
    if (youtube !== session) return;
    const selected = session.selected;
    const broadcast = session.broadcasts.find(item => item.id === selected);
    if (!broadcast || !broadcast.chatId) {
      session.chat = 'Sélectionnez un direct avec chat actif.';
      return;
    }
    try {
      const url = new URL('https://www.googleapis.com/youtube/v3/liveChat/messages');
      url.searchParams.set('part', 'snippet,authorDetails');
      url.searchParams.set('liveChatId', broadcast.chatId);
      url.searchParams.set('maxResults', '200');
      if (session.pageToken) url.searchParams.set('pageToken', session.pageToken);
      const data = await api(url, session.token);
      if (youtube !== session || session.selected !== selected) return;
      if (!Array.isArray(data.items)) throw new Error('Réponse du chat YouTube invalide.');
      for (const item of data.items) {
        if (item.snippet?.displayMessage) addMessage('YouTube', item.authorDetails?.displayName || 'YouTube', item.snippet.displayMessage);
      }
      session.pageToken = data.nextPageToken || '';
      session.chat = 'Chat connecté';
      scheduleYoutube(session, Math.max(1000, Number(data.pollingIntervalMillis) || 5000));
    } catch (error) {
      if (youtube !== session || session.selected !== selected) return;
      session.chat = `Chat YouTube : ${error.message}`;
      scheduleYoutube(session, 30000);
    }
  }

  function disconnect(platform) {
    if (platform === 'twitch' && twitch) {
      const session = twitch;
      twitch = null;
      clearTimeout(session.timer);
      clearTimeout(session.expiryTimer);
      if (session.socket) session.socket.destroy();
    } else if (platform === 'youtube' && youtube) {
      const session = youtube;
      youtube = null;
      clearTimeout(session.timer);
      clearTimeout(session.expiryTimer);
    }
  }

  async function connect(platform, input) {
    if (!input || typeof input.token !== 'string' || !input.token || input.token.length > 4096 ||
        /[\x00-\x20\x7f]/.test(input.token) || typeof input.clientId !== 'string' ||
        !input.clientId || input.clientId.length > 255 || /[\x00-\x20\x7f]/.test(input.clientId) ||
        !Number.isFinite(input.expiresIn) || input.expiresIn < 1 || input.expiresIn > 86400 * 90) {
      throw new Error('Autorisation invalide.');
    }
    if (platform === 'twitch') {
      let validation;
      try {
        const response = await request('https://id.twitch.tv/oauth2/validate', {
          headers: { Authorization: `OAuth ${input.token}` }, signal: AbortSignal.timeout(15000)
        });
        if (!response.ok) throw new Error();
        validation = await response.json();
      } catch { throw new Error('Autorisation Twitch invalide ou expirée.'); }
      if (validation.client_id !== input.clientId || !validation.user_id ||
          !/^[a-z0-9_]{1,25}$/.test(validation.login || '') ||
          !Number.isFinite(validation.expires_in) || validation.expires_in < 1 ||
          !Array.isArray(validation.scopes) || !['chat:read', 'channel:manage:broadcast'].every(scope => validation.scopes.includes(scope))) {
        throw new Error('Autorisations Twitch insuffisantes.');
      }
      disconnect('twitch');
      const session = { token: input.token, clientId: input.clientId, id: validation.user_id, login: validation.login, chat: '', socket: null, timer: null };
      twitch = session;
      session.expiryTimer = setTimeout(() => disconnect('twitch'), Math.min(input.expiresIn * 1000, validation.expires_in * 1000, 2147483647));
      twitchChat(session);
    } else if (platform === 'youtube') {
      const channels = await api('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', input.token);
      if (!Array.isArray(channels.items) || !channels.items[0]?.id) throw new Error('Aucune chaîne YouTube accessible avec ce compte.');
      const session = { token: input.token, name: channels.items[0].snippet?.title || 'YouTube', broadcasts: [], selected: '', pageToken: '', chat: '', timer: null };
      await refreshBroadcasts(session);
      disconnect('youtube');
      youtube = session;
      session.expiryTimer = setTimeout(() => disconnect('youtube'), Math.min(input.expiresIn * 1000, 2147483647));
      pollYoutube(session);
    } else throw new Error('Plateforme inconnue.');
  }

  async function refreshYoutube() {
    if (!youtube) throw new Error('Connectez YouTube.');
    const session = youtube;
    await refreshBroadcasts(session);
    if (youtube !== session) return;
    session.pageToken = '';
    scheduleYoutube(session, 0);
  }

  function selectYoutube(id) {
    if (!youtube || typeof id !== 'string' || !youtube.broadcasts.some(item => item.id === id)) throw new Error('Direct YouTube introuvable.');
    youtube.selected = id;
    youtube.pageToken = '';
    scheduleYoutube(youtube, 0);
  }

  async function setTitle(title, targets) {
    if (typeof title !== 'string' || !title.trim() || title.length > 100 || !Array.isArray(targets) ||
        !targets.length || targets.some(item => !['twitch', 'youtube'].includes(item))) throw new Error('Titre ou plateformes invalides.');
    const results = [];
    for (const target of new Set(targets)) {
      try {
        if (target === 'twitch') {
          if (!twitch) throw new Error('Twitch non connecté.');
          await api(`https://api.twitch.tv/helix/channels?broadcaster_id=${encodeURIComponent(twitch.id)}`, twitch.token, {
            method: 'PATCH', headers: { 'Client-Id': twitch.clientId, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: title.trim() })
          });
        } else {
          if (!youtube || !youtube.selected) throw new Error('Sélectionnez un direct YouTube.');
          const session = youtube;
          const selected = session.selected;
          const video = await api(`https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${encodeURIComponent(selected)}`, session.token);
          const snippet = video.items?.[0]?.snippet;
          if (!snippet?.categoryId) throw new Error('Vidéo YouTube introuvable.');
          const update = { title: title.trim(), categoryId: snippet.categoryId, description: snippet.description ?? '' };
          if (snippet.tags) update.tags = snippet.tags;
          if (snippet.defaultLanguage) update.defaultLanguage = snippet.defaultLanguage;
          if (snippet.defaultAudioLanguage) update.defaultAudioLanguage = snippet.defaultAudioLanguage;
          await api('https://www.googleapis.com/youtube/v3/videos?part=snippet', session.token, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: selected, snippet: update })
          });
          const broadcast = session.broadcasts.find(item => item.id === selected);
          if (broadcast) broadcast.title = title.trim();
        }
        results.push({ platform: target, ok: true });
      } catch (error) {
        results.push({ platform: target, ok: false, error: error.message });
      }
    }
    return results;
  }

  function status() {
    return {
      twitch: twitch ? { connected: true, name: twitch.login, chat: twitch.chat } : { connected: false },
      youtube: youtube ? { connected: true, name: youtube.name, chat: youtube.chat, selected: youtube.selected,
        broadcasts: youtube.broadcasts.map(({ id, title, state }) => ({ id, title, state })) } : { connected: false },
      messages: messages.slice()
    };
  }
  return { connect, disconnect, refreshYoutube, selectYoutube, setTitle, status, close: () => { disconnect('twitch'); disconnect('youtube'); } };
}

module.exports = { createPlatforms };

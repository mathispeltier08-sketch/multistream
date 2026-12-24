'use strict';

const $ = selector => document.querySelector(selector);
const form = $('#form');
let busy = false;
let current = null;
let localError = '';
let connectionError = false;
let relayOnline = false;

function render(data) {
  current = data;
  const labels = { idle: 'À l’arrêt', waiting: 'En attente d’OBS', live: 'Diffusion en cours', stopping: 'Arrêt en cours', error: 'Erreur' };
  $('#status').textContent = labels[data.state] || 'Inconnu';
  $('#dot').className = `dot ${data.state}`;
  $('#obs-url').textContent = `rtmp://127.0.0.1:${data.rtmpPort}/live`;
  const active = ['waiting', 'live', 'stopping'].includes(data.state);
  $('#start').disabled = busy || !relayOnline || active || !data.destinations.length;
  $('#stop').disabled = busy || !relayOnline || !active || data.state === 'stopping';
  for (const element of form.elements) element.disabled = busy || !relayOnline || active;
  $('#count').textContent = data.destinations.length;
  $('#empty').hidden = data.destinations.length > 0;
  const list = $('#destinations');
  list.replaceChildren();
  for (const destination of data.destinations) {
    const item = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = destination.name;
    const button = document.createElement('button');
    button.textContent = 'Supprimer';
    button.type = 'button';
    button.className = 'secondary';
    button.disabled = busy || !relayOnline || active;
    button.addEventListener('click', () => action('/api/destinations/delete', { id: destination.id }));
    item.append(name, button);
    list.append(item);
  }
  $('#notice').textContent = localError || data.message;
  $('#notice').hidden = !$('#notice').textContent;
}

async function request(url, body) {
  const response = await fetch(url, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Une erreur est survenue.');
  return data;
}

async function action(url, body = {}) {
  if (busy) return false;
  busy = true;
  localError = '';
  if (current) render(current);
  try {
    const data = await request(url, body);
    current = data;
    return true;
  } catch (error) {
    localError = error.message;
    return false;
  } finally {
    busy = false;
    if (current) render(current);
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(form));
  if (await action('/api/destinations', values)) form.reset();
});
$('#start').addEventListener('click', () => action('/api/start'));
$('#stop').addEventListener('click', () => action('/api/stop'));

async function refresh() {
  try {
    const data = await request('/api/status');
    relayOnline = true;
    if (connectionError) {
      localError = '';
      connectionError = false;
    }
    if (!busy) render(data);
  } catch {
    relayOnline = false;
    localError = 'Relais inaccessible. Vérifiez sa connexion et sa configuration.';
    connectionError = true;
    if (current) render(current);
    else {
      $('#notice').textContent = localError;
      $('#notice').hidden = false;
    }
    $('#status').textContent = 'Relais inaccessible';
    $('#dot').className = 'dot error';
  }
}
refresh();
setInterval(refresh, 2000);

let relayBusy = false;
$('#relay-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (relayBusy) return;
  relayBusy = true;
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));
  const button = form.querySelector('button');
  button.disabled = true;
  $('#relay-notice').hidden = true;
  try {
    const result = await request('/api/relay', values);
    form.elements.password.value = '';
    $('#relay-status').textContent = `Relais configuré : ${result.address}`;
    await refresh();
  } catch (error) {
    $('#relay-notice').textContent = error.message;
    $('#relay-notice').hidden = false;
  } finally {
    relayBusy = false;
    button.disabled = false;
  }
});

async function refreshRelay() {
  try {
    const status = await request('/api/relay');
    if (status.connected) $('#relay-status').textContent = status.error || `Relais configuré : ${status.address}`;
  } catch { $('#relay-status').textContent = 'Statut de la connexion indisponible.'; }
}
setInterval(refreshRelay, 2000);

let platformBusy = false;
let platformError = '';
let platforms = null;

function platformNotice(text) {
  platformError = text;
  $('#platform-notice').textContent = text;
  $('#platform-notice').hidden = !text;
}

function renderPlatforms(data) {
  platforms = data;
  for (const name of ['twitch', 'youtube']) {
    const account = data[name];
    $(`#${name}-status`).textContent = account.connected ? `${account.name} · ${account.chat || 'Connecté'}` : 'Non connecté';
    $(`#${name}-connect`).disabled = platformBusy || account.connected;
    $(`#${name}-disconnect`).disabled = platformBusy || !account.connected;
  }
  $('#youtube-refresh').disabled = platformBusy || !data.youtube.connected;
  const select = $('#youtube-broadcast');
  if (document.activeElement !== select) {
    select.replaceChildren(new Option('Aucun direct sélectionné', ''));
    for (const broadcast of data.youtube.broadcasts || []) {
      select.add(new Option(`${broadcast.title} (${broadcast.state})`, broadcast.id));
    }
    select.value = data.youtube.selected || '';
  }
  select.disabled = platformBusy || !data.youtube.connected;
  const chat = $('#chat');
  const stickToBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 30;
  chat.replaceChildren();
  for (const message of data.messages) {
    const line = document.createElement('p');
    const author = document.createElement('strong');
    author.textContent = `[${message.platform}] ${message.author} : `;
    line.append(author, document.createTextNode(message.text));
    chat.append(line);
  }
  if (stickToBottom) chat.scrollTop = chat.scrollHeight;
  $('#chat-empty').hidden = data.messages.length > 0;
}

async function platformAction(route, body) {
  if (platformBusy) return null;
  platformBusy = true;
  platformNotice('');
  if (platforms) renderPlatforms(platforms);
  try {
    return await request(route, body);
  } catch (error) {
    platformNotice(error.message);
    return null;
  } finally {
    platformBusy = false;
    if (platforms) renderPlatforms(platforms);
    refreshPlatforms();
  }
}

function authorize(platform) {
  const clientId = $(`#${platform}-client`).value.trim();
  if (!clientId) return platformNotice('Indiquez le Client ID de votre application développeur.');
  const state = crypto.randomUUID();
  const redirect = `${location.origin}/`;
  sessionStorage.setItem('multistream-oauth', JSON.stringify({ state, platform, clientId, time: Date.now() }));
  const url = new URL(platform === 'twitch' ? 'https://id.twitch.tv/oauth2/authorize' : 'https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirect);
  url.searchParams.set('response_type', 'token');
  url.searchParams.set('scope', platform === 'twitch' ? 'chat:read channel:manage:broadcast' : 'https://www.googleapis.com/auth/youtube.force-ssl');
  url.searchParams.set('state', state);
  location.assign(url.href);
}

async function finishAuthorization() {
  if (!location.hash) return;
  const parameters = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname);
  let saved;
  try { saved = JSON.parse(sessionStorage.getItem('multistream-oauth')); } catch { saved = null; }
  sessionStorage.removeItem('multistream-oauth');
  if (!saved || saved.state !== parameters.get('state') || Date.now() - saved.time > 600000 ||
      !['twitch', 'youtube'].includes(saved.platform)) return platformNotice('Réponse d’autorisation inattendue ou expirée.');
  if (parameters.has('error')) return platformNotice('Autorisation refusée par la plateforme.');
  const token = parameters.get('access_token');
  const expiresIn = Number(parameters.get('expires_in'));
  if (!token || parameters.get('token_type')?.toLowerCase() !== 'bearer' || !expiresIn) {
    return platformNotice('Réponse d’autorisation invalide.');
  }
  const result = await platformAction('/api/platforms/connect', { platform: saved.platform, clientId: saved.clientId, token, expiresIn });
  if (result) renderPlatforms(result);
}

for (const name of ['twitch', 'youtube']) {
  $(`#${name}-connect`).addEventListener('click', () => authorize(name));
  $(`#${name}-disconnect`).addEventListener('click', () => platformAction('/api/platforms/disconnect', { platform: name }));
}
$('#youtube-refresh').addEventListener('click', () => platformAction('/api/platforms/youtube/refresh', {}));
$('#youtube-broadcast').addEventListener('change', event => {
  if (event.target.value) platformAction('/api/platforms/youtube/select', { id: event.target.value });
});
$('#title-form').addEventListener('submit', async event => {
  event.preventDefault();
  const formData = new FormData(event.currentTarget);
  const result = await platformAction('/api/platforms/title', { title: formData.get('title'), targets: formData.getAll('targets') });
  if (result) {
    platformNotice(result.results.map(item => `${item.platform}: ${item.ok ? 'titre mis à jour' : item.error}`).join(' · '));
  }
});

async function refreshPlatforms() {
  if (platformBusy) return;
  try { renderPlatforms(await request('/api/platforms')); }
  catch { if (!platformError) platformNotice('Studio local inaccessible.'); }
}
finishAuthorization();
refreshPlatforms();
setInterval(refreshPlatforms, 3000);

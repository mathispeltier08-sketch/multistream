'use strict';

const $ = selector => document.querySelector(selector);
const form = $('#form');
let busy = false;
let current = null;
let localError = '';
let connectionError = false;

function render(data) {
  current = data;
  const labels = { idle: 'À l’arrêt', waiting: 'En attente d’OBS', live: 'Diffusion en cours', stopping: 'Arrêt en cours', error: 'Erreur' };
  $('#status').textContent = labels[data.state] || 'Inconnu';
  $('#dot').className = `dot ${data.state}`;
  $('#obs-url').textContent = `rtmp://127.0.0.1:${data.rtmpPort}/live`;
  const active = ['waiting', 'live', 'stopping'].includes(data.state);
  $('#start').disabled = busy || active || !data.destinations.length;
  $('#stop').disabled = busy || !active || data.state === 'stopping';
  for (const element of form.elements) element.disabled = busy || active;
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
    button.disabled = busy || active;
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
    if (connectionError) {
      localError = '';
      connectionError = false;
    }
    if (!busy) render(data);
  } catch {
    localError = 'Connexion impossible. Vérifiez le serveur et le tunnel SSH.';
    connectionError = true;
    if (current) render(current);
    else {
      $('#notice').textContent = localError;
      $('#notice').hidden = false;
    }
  }
}
refresh();
setInterval(refresh, 2000);

'use strict';

const fs = require('node:fs');
const { randomBytes } = require('node:crypto');
const { createRemote } = require('./remote');

async function main() {
  const args = process.argv.slice(2);
  const values = {};
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    if (!['--address', '--password', '--certificate'].includes(name) ||
        values[name] !== undefined || !args[index + 1]) throw new Error('Arguments invalides.');
    values[name] = args[index + 1];
  }
  if (!values['--address'] || !values['--password'] || !values['--certificate']) {
    throw new Error('Arguments incomplets.');
  }
  const streamKey = randomBytes(32).toString('base64url');
  const relay = createRemote({ enableTunnel: false });
  try {
    await relay.configure({
      address: values['--address'],
      password: values['--password'],
      certificate: fs.readFileSync(values['--certificate'], 'utf8'),
      streamKey
    });
    const current = await relay.call('GET', '/api/status');
    if (current.status !== 200) throw new Error(current.data.error || 'Statut du relais indisponible.');
    if (!['waiting', 'live', 'stopping'].includes(current.data.state)) {
      const started = await relay.call('POST', '/api/start', {});
      if (started.status !== 200) throw new Error(started.data.error || 'Le relais a refusé le démarrage.');
      if (started.data.state === 'error') throw new Error(started.data.message || 'FFmpeg ne démarre pas correctement.');
    }
    console.log(`Serveur OBS : rtmp://${relay.status().address}/live`);
    console.log(`Clé OBS : ${relay.status().streamKey}`);
    console.log('Le relais attend maintenant la connexion OBS.');
  } finally {
    relay.close();
  }
}

main().catch(error => {
  console.error(`Préparation impossible : ${error.message}`);
  process.exitCode = 1;
});

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const forge = require('node-forge');

function relayIdentity(directory) {
  const keyFile = path.join(directory, 'relay-key.pem');
  const certFile = path.join(directory, 'relay-cert.pem');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const hasKey = fs.existsSync(keyFile);
  const hasCert = fs.existsSync(certFile);
  if (hasKey !== hasCert) throw new Error('Certificat du relais incomplet.');
  if (!hasKey) {
    const keys = forge.pki.rsa.generateKeyPair({ bits: 2048 });
    const cert = forge.pki.createCertificate();
    cert.publicKey = keys.publicKey;
    cert.serialNumber = `01${forge.util.bytesToHex(forge.random.getBytesSync(16))}`;
    cert.validity.notBefore = new Date(Date.now() - 60000);
    cert.validity.notAfter = new Date(Date.now() + 5 * 365 * 24 * 60 * 60 * 1000);
    const subject = [{ name: 'commonName', value: 'Multistream relay' }];
    cert.setSubject(subject);
    cert.setIssuer(subject);
    cert.setExtensions([
      { name: 'basicConstraints', cA: true },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, keyCertSign: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectKeyIdentifier' }
    ]);
    cert.sign(keys.privateKey, forge.md.sha256.create());
    fs.writeFileSync(keyFile, forge.pki.privateKeyToPem(keys.privateKey), { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(certFile, forge.pki.certificateToPem(cert), { mode: 0o600, flag: 'wx' });
  }
  return { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) };
}

module.exports = { relayIdentity };

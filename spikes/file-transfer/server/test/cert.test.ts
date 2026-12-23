import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadOrCreateIdentity, spkiSha256 } from '../cert.ts';

test('the identity is made once, owner-only, self-signed and stable across loads', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-cert-'));
  try {
    const first = loadOrCreateIdentity(home);
    const second = loadOrCreateIdentity(home);
    assert.equal(second.spkiSha256, first.spkiSha256);
    const certificate = new crypto.X509Certificate(first.certPem);
    assert.equal(certificate.verify(certificate.publicKey), true);
    assert.equal(certificate.publicKey.asymmetricKeyDetails?.namedCurve, 'prime256v1');
    assert.equal(spkiSha256(certificate.publicKey), first.spkiSha256);
    for (const file of fs.readdirSync(home).filter((name) => name.endsWith('.pem'))) {
      assert.equal(fs.statSync(path.join(home, file)).mode & 0o777, 0o600);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a key others can read is refused', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-cert-'));
  try {
    loadOrCreateIdentity(home);
    fs.chmodSync(path.join(home, 'transfer-tls-key.pem'), 0o644);
    assert.throws(() => loadOrCreateIdentity(home), /must be 600/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

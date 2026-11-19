/**
 * The file-transfer port's TLS identity: an ECDSA P-256 key and a self-signed certificate, made
 * once and kept in the agent home with mode 0600. Devices never trust it by name or CA; they pin
 * the SHA-256 of its SubjectPublicKeyInfo, which reaches them over the Noise link.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as der from './der.ts';

const KEY_FILE = 'transfer-tls-key.pem';
const CERT_FILE = 'transfer-tls-cert.pem';
const OWNER_ONLY = 0o600;
const OID_ECDSA_WITH_SHA256 = '1.2.840.10045.4.3.2';
const OID_COMMON_NAME = '2.5.4.3';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';
const OID_EXT_KEY_USAGE = '2.5.29.37';
const OID_SERVER_AUTH = '1.3.6.1.5.5.7.3.1';
const COMMON_NAME = 'AuthDeck Agent file transfer';
const SERIAL_BYTES = 16;
const BACKDATE_MS = 24 * 60 * 60 * 1000;
/** RFC 5280 §4.1.2.5: "no well-defined expiration date". The pin, not the date, is the trust. */
const NO_EXPIRY = new Date(Date.UTC(9999, 11, 31, 23, 59, 59));

export interface TlsIdentity {
  keyPem: string;
  certPem: string;
  /** base64 of SHA-256 over the DER SubjectPublicKeyInfo: what devices pin. */
  spkiSha256: string;
}

export function spkiSha256(publicKey: crypto.KeyObject): string {
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(spki).digest('base64');
}

function signatureAlgorithm(): Buffer {
  return der.sequence(der.objectIdentifier(OID_ECDSA_WITH_SHA256));
}

function name(commonName: string): Buffer {
  return der.sequence(der.set(der.sequence(der.objectIdentifier(OID_COMMON_NAME), der.utf8String(commonName))));
}

function extensions(): Buffer {
  const basicConstraints = der.sequence(
    der.objectIdentifier(OID_BASIC_CONSTRAINTS),
    der.boolean(true),
    der.octetString(der.sequence()), // cA defaults to FALSE
  );
  const serverAuthOnly = der.sequence(
    der.objectIdentifier(OID_EXT_KEY_USAGE),
    der.octetString(der.sequence(der.objectIdentifier(OID_SERVER_AUTH))),
  );
  return der.explicit(3, der.sequence(basicConstraints, serverAuthOnly));
}

/** RFC 5280 §4.1: a v3 certificate, issuer = subject, signed by its own key. */
export function selfSignedCertificate(privateKey: crypto.KeyObject, publicKey: crypto.KeyObject, now: Date): string {
  const tbs = der.sequence(
    der.explicit(0, der.smallInteger(2)), // v3
    der.unsignedInteger(crypto.randomBytes(SERIAL_BYTES)),
    signatureAlgorithm(),
    name(COMMON_NAME),
    der.sequence(der.time(new Date(now.getTime() - BACKDATE_MS)), der.time(NO_EXPIRY)),
    name(COMMON_NAME),
    publicKey.export({ type: 'spki', format: 'der' }),
    extensions(),
  );
  const signature = crypto.sign('sha256', tbs, { key: privateKey, dsaEncoding: 'der' });
  const certDer = der.sequence(tbs, signatureAlgorithm(), der.bitString(signature));
  const base64Lines = certDer.toString('base64').match(/.{1,64}/g) ?? [];
  return `-----BEGIN CERTIFICATE-----\n${base64Lines.join('\n')}\n-----END CERTIFICATE-----\n`;
}

function writeOwnerOnly(file: string, contents: string): void {
  const staging = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(staging, contents, { mode: OWNER_ONLY, flag: 'wx' });
  fs.renameSync(staging, file);
}

function createIdentity(home: string, now: Date): void {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  writeOwnerOnly(path.join(home, KEY_FILE), keyPem);
  writeOwnerOnly(path.join(home, CERT_FILE), selfSignedCertificate(privateKey, publicKey, now));
}

/** Loads the identity from `home`, creating it the first time. Refuses a key others can read. */
export function loadOrCreateIdentity(home: string, now = new Date()): TlsIdentity {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const keyFile = path.join(home, KEY_FILE);
  if (!fs.existsSync(keyFile)) createIdentity(home, now);
  const mode = fs.statSync(keyFile).mode & 0o777;
  if (process.platform !== 'win32' && mode !== OWNER_ONLY) {
    throw new Error(`${keyFile} has mode ${mode.toString(8)}; it must be 600. Run chmod 600 on it, or delete it to make a new one.`);
  }
  const keyPem = fs.readFileSync(keyFile, 'utf8');
  const certPem = fs.readFileSync(path.join(home, CERT_FILE), 'utf8');
  const certificate = new crypto.X509Certificate(certPem);
  if (!certificate.checkPrivateKey(crypto.createPrivateKey(keyPem))) {
    throw new Error(`${CERT_FILE} does not match ${KEY_FILE} in ${home}; delete both to make a new pair.`);
  }
  return { keyPem, certPem, spkiSha256: spkiSha256(certificate.publicKey) };
}

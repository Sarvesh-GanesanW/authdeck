/**
 * `authdeck send` against the real agent (startAgent) on a temp home: phones paired by QR code over
 * the app's own link code, which take, download and finish the offered files over HTTPS, or decline
 * them. Ports 47730–47739; homes under <repo>/.t/.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { after, afterEach, beforeEach, describe, it } from 'node:test';

import { startAgent, type RunningAgent } from '../../src/agent';
import { loadConfig, loadLinkKey } from '../../src/config';
import { envSocketPath } from '../../src/envSocketContract';
import type { AgentEvent } from '../../src/events';
import { CERT_FILE } from '../../src/transfer/cert';
import { newDeviceKey, pairByQr, type LinkedDevice } from '../helpers/link';
import { runInProcess } from './helpers/inProcess';

const PORTS = { link: 47730, transfer: 47731 } as const;
const REPO = path.resolve(import.meta.dirname, '../../..');
const SCRATCH = path.join(REPO, '.t');
const MIB = 1024 * 1024;

const savedHome = process.env.AUTHDECK_HOME;
let home = '';
let files = '';
let agent: RunningAgent;
let events: AgentEvent[];

beforeEach(async () => {
  fs.mkdirSync(SCRATCH, { recursive: true });
  home = fs.mkdtempSync(path.join(SCRATCH, 'send-'));
  files = fs.mkdtempSync(path.join(SCRATCH, 'send-files-'));
  process.env.AUTHDECK_HOME = home;
  loadConfig(home);
  events = [];
  agent = await startAgent({ port: PORTS.link, transferPort: PORTS.transfer, dryRun: true, onEvent: (event) => events.push(event) }, () => {});
});

afterEach(async () => {
  await agent.stop();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(files, { recursive: true, force: true });
});

after(() => {
  if (savedHome === undefined) delete process.env.AUTHDECK_HOME;
  else process.env.AUTHDECK_HOME = savedHome;
});

async function pairPhone(deviceId: string, deviceName: string): Promise<LinkedDevice> {
  const window = agent.openPairing();
  return pairByQr(agent.port, loadLinkKey(home).public, window.pairSecret, newDeviceKey(), { deviceId, deviceName });
}

function writeFile(name: string, bytes: Buffer): string {
  const file = path.join(files, name);
  fs.writeFileSync(file, bytes);
  return file;
}

function send(argv: string[]) {
  return runInProcess(['send', ...argv], { cwd: files, socketPath: envSocketPath(home, process.platform, 'test') });
}

async function until<T>(find: () => T | undefined, what: string): Promise<T> {
  for (let tries = 0; tries < 250; tries++) {
    const found = find();
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function offerFor(phone: LinkedDevice, name: string): Promise<{ offerId: string; name: string; size: number }> {
  return until(() => phone.events.find((e) => e.event === 'file.offered' && e.data.name === name)?.data, `the offer of ${name}`);
}

/** HTTPS to the transfer port, trusting the agent's own certificate (as the phone pins it). */
function call(method: string, urlPath: string, token: string, options: { body?: Buffer; range?: string } = {}): Promise<{ status: number; bytes: Buffer }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | number> = { authorization: `Bearer ${token}` };
    if (options.range) headers.range = options.range;
    if (options.body) headers['content-length'] = options.body.length;
    const request = https.request(
      { host: '127.0.0.1', port: PORTS.transfer, method, path: urlPath, ca: fs.readFileSync(path.join(home, CERT_FILE)), checkServerIdentity: () => undefined, agent: false, headers },
      (response) => {
        const pieces: Buffer[] = [];
        response.on('data', (piece: Buffer) => pieces.push(piece));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, bytes: Buffer.concat(pieces) }));
      },
    );
    request.on('error', reject);
    request.end(options.body);
  });
}

/** What the phone app does on Save: pull the offer, download each chunk, finish. Returns the bytes. */
async function takeOffer(phone: LinkedDevice, offerId: string): Promise<Buffer> {
  const pull = (await phone.request('file.pull', { offerId, chunkSize: MIB })).result;
  const pieces: Buffer[] = [];
  for (let start = 0; start < pull.size; start += MIB) {
    const end = Math.min(pull.size, start + MIB) - 1;
    const chunk = await call('GET', `/ft/v1/transfers/${pull.transferId}/data`, pull.token, { range: `bytes=${start}-${end}` });
    assert.equal(chunk.status, 206);
    pieces.push(chunk.bytes);
  }
  const finish = await call('POST', `/ft/v1/transfers/${pull.transferId}/finish`, pull.token, { body: Buffer.from('{}') });
  assert.equal(finish.status, 200);
  return Buffer.concat(pieces);
}

describe('authdeck send', () => {
  it('sends to the only phone, which takes the files; prints a line per file and exits 0', async () => {
    const phone = await pairPhone('pixel', 'Pixel 8');
    const photo = crypto.randomBytes(2 * MIB + 17);
    writeFile('photo.jpg', photo);
    writeFile('notes.txt', Buffer.from('hello'));
    const running = send(['photo.jpg', 'notes.txt']);
    const received = await Promise.all(['photo.jpg', 'notes.txt'].map(async (name) => takeOffer(phone, (await offerFor(phone, name)).offerId)));
    const outcome = await running;
    assert.equal(outcome.code, 0, outcome.stderr);
    assert.deepEqual(received[0], photo);
    assert.equal(received[1]!.toString(), 'hello');
    assert.match(outcome.stdout, /✔ Sent photo\.jpg to Pixel 8 \(2\.10 MB\)\.\n/);
    assert.match(outcome.stdout, /✔ Sent notes\.txt to Pixel 8 \(5 B\)\.\n/);
    assert.match(outcome.stderr, /^Waiting for Pixel 8 to take photo\.jpg…$/m, 'a pipe gets one line per change of state');
    assert.ok(!outcome.stderr.includes(files), 'no full path in the output');
    assert.ok(events.some((e) => e.type === 'transfer.offerEnded' && e.outcome === 'accepted'), 'the desktop hears the CLI\'s offers too');
  });

  it('exits 77 when the phone declines, naming the file', async () => {
    const phone = await pairPhone('pixel', 'Pixel 8');
    writeFile('secret.pdf', Buffer.from('pdf'));
    const running = send(['secret.pdf']);
    const offer = await offerFor(phone, 'secret.pdf');
    await phone.request('file.cancel', { offerId: offer.offerId });
    const outcome = await running;
    assert.equal(outcome.code, 77);
    assert.equal(outcome.stdout, '');
    assert.match(outcome.stderr, /✗ Pixel 8 declined secret\.pdf\.\n$/);
  });

  it('lists the devices and exits 64 when several can receive and no --device is given; --device picks one in any case', async () => {
    await pairPhone('pixel', 'Pixel 8');
    const ipad = await pairPhone('ipad', 'iPad mini');
    writeFile('a.txt', Buffer.from('a'));
    const several = await send(['a.txt']);
    assert.equal(several.code, 64);
    assert.match(several.stderr, /✗ 2 devices can receive files: (Pixel 8, iPad mini|iPad mini, Pixel 8)\.\n {2}Name one with --device, for example --device "/);
    assert.equal(agent.connectedDeviceIds().size, 2);

    const running = send(['a.txt', '--device', 'IPAD MINI']);
    await takeOffer(ipad, (await offerFor(ipad, 'a.txt')).offerId);
    const outcome = await running;
    assert.equal(outcome.code, 0, outcome.stderr);
    assert.match(outcome.stdout, /✔ Sent a\.txt to iPad mini/);

    const unknown = await send(['a.txt', '--device', 'Pixel 9']);
    assert.equal(unknown.code, 64);
    assert.match(unknown.stderr, /No paired phone or tablet is named Pixel 9\./);
  });

  it('refuses a missing file and a folder before asking the agent (66), and says when no device can receive (69)', async () => {
    const missing = await send(['nope.txt']);
    assert.equal(missing.code, 66);
    assert.match(missing.stderr, /✗ nope\.txt doesn't exist\./);
    fs.mkdirSync(path.join(files, 'album'));
    const folder = await send(['album']);
    assert.equal(folder.code, 66);
    assert.match(folder.stderr, /✗ album is a folder, not a file\.\n {2}Name files to send; to send a folder, zip it first\./);
    writeFile('a.txt', Buffer.from('a'));
    const nobody = await send(['a.txt']);
    assert.equal(nobody.code, 69);
    assert.match(nobody.stderr, /No phone or tablet can receive files from this computer\./);
  });

  it('cancelling on the computer ends the command with 75', async () => {
    const phone = await pairPhone('pixel', 'Pixel 8');
    writeFile('a.txt', Buffer.from('a'));
    const running = send(['a.txt']);
    const offer = await offerFor(phone, 'a.txt');
    assert.equal(await agent.cancelTransfer(offer.offerId), true);
    const outcome = await running;
    assert.equal(outcome.code, 75);
    assert.match(outcome.stderr, /✗ a\.txt was cancelled before it arrived\./);
    assert.ok(events.some((e) => e.type === 'transfer.offerEnded' && e.offerId === offer.offerId && e.outcome === 'cancelled'));
  });
});

describe('authdeck send, arguments', () => {
  it('--help prints the send help and exits 0', async () => {
    const outcome = await send(['--help']);
    assert.equal(outcome.code, 0);
    assert.match(outcome.stdout, /^authdeck send: files from this computer to your phone or tablet/);
    assert.match(outcome.stdout, /--device <name>/);
  });

  it('bad usage prints the error, then the send help, and exits 64', async () => {
    const none = await send([]);
    assert.equal(none.code, 64);
    assert.match(none.stderr, /✗ Name the files to send: authdeck send photo\.jpg notes\.pdf\n {2}Run authdeck send --help\.\n\nauthdeck send:/);
    const unknown = await send(['a.txt', '--force']);
    assert.equal(unknown.code, 64);
    assert.match(unknown.stderr, /authdeck send has no option --force\./);
  });

  it('exits 69 when AuthDeck Agent is not running', async () => {
    await agent.stop();
    writeFile('a.txt', Buffer.from('a'));
    const outcome = await send(['a.txt']);
    assert.equal(outcome.code, 69);
    assert.match(outcome.stderr, /AuthDeck Agent isn't running on this computer\./);
    agent = await startAgent({ port: PORTS.link, transferPort: PORTS.transfer, dryRun: true }, () => {});
  });
});

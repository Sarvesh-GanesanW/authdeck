/**
 * Many files at once, and a Wi-Fi that drops at the wrong moment: no file may get lost on the way.
 * A phone that sends what it announced is never refused, one that floods is held back and told how
 * long to wait, offers wait their turn, and a finish whose reply was lost is answered again.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { AgentError } from '../../src/errors';
import type { TransferEvent } from '../../src/events';
import type { FileEventMessage } from '../../src/protocol';
import { FILE_REQUEST_CEILING, FILE_REQUEST_RATE, RequestAllowance } from '../../src/transfer/allowance';
import { CERT_FILE } from '../../src/transfer/cert';
import { FinishedTransfers } from '../../src/transfer/finished';
import type { UploadRecord } from '../../src/transfer/records';
import {
  FileTransfers,
  MAX_OFFERS_PER_DEVICE,
  MAX_OPEN_TRANSFERS_PER_DEVICE,
  OFFER_IN_LINE_TTL_MS,
  UNSTARTED_TTL_MS,
  type FileTransfersDeps,
} from '../../src/transfer/service';
import { tempDir } from './helpers';

const MIB = 1024 * 1024;
/** More files than the requests a phone may have open: what is beyond has to come back by itself. */
const MANY = FILE_REQUEST_RATE.burst + 8;
const sha = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');

interface Ticket {
  transferId: string;
  token: string;
}

interface Reply {
  status: number;
  body: Record<string, unknown>;
}

interface Rig {
  files: FileTransfers;
  receiveDir: string;
  events: TransferEvent[];
  paired: Set<string>;
  /** What the link sent to a device. */
  sent: { deviceId: string; message: FileEventMessage }[];
  advance: (ms: number) => void;
  /** A file.* request of a paired phone. */
  ask: (method: string, params: Record<string, unknown>, deviceId?: string) => Promise<any>;
  /** A request on the transfer port over kept-open connections. */
  call: (method: string, urlPath: string, token: string, body?: Buffer) => Promise<Reply>;
  /** A small file on this computer. */
  source: (name: string, content?: string) => string;
}

let stop: (() => Promise<void>) | null = null;
afterEach(async () => {
  await stop?.();
  stop = null;
});

async function startRig(overrides: Partial<FileTransfersDeps> = {}, root = tempDir('authdeck-many-')): Promise<Rig> {
  let now = 1_700_000_000_000;
  const home = path.join(root, 'home');
  const receiveDir = path.join(root, 'Received');
  const outbox = path.join(root, 'outbox');
  fs.mkdirSync(outbox, { recursive: true });
  const events: TransferEvent[] = [];
  const sent: Rig['sent'] = [];
  const paired = new Set(['phone', 'tablet']);
  const files = await FileTransfers.start({
    home,
    port: 0,
    host: '127.0.0.1',
    receiveDir: () => receiveDir,
    isPaired: (deviceId) => paired.has(deviceId),
    deviceName: (deviceId) => deviceId,
    platform: 'linux',
    log: () => {},
    emit: (event) => events.push(event),
    now: () => now,
    freeBytes: async () => 100 * 1024 ** 3,
    markReceived: async () => {},
    ...overrides,
  });
  files.bind({ sendTo: (deviceId, message) => sent.push({ deviceId, message }), connected: () => new Set(['phone']) });
  const agent = new https.Agent({ keepAlive: true, maxSockets: 3 });
  const ca = fs.readFileSync(path.join(home, CERT_FILE));
  stop = async () => {
    agent.destroy();
    await files.stop();
  };
  return {
    files,
    receiveDir,
    events,
    paired,
    sent,
    advance: (ms) => (now += ms),
    ask: (method, params, deviceId = 'phone') => files.handleLink(deviceId, method, params),
    call: (method, urlPath, token, body) =>
      new Promise((resolve, reject) => {
        const request = https.request(
          { host: '127.0.0.1', port: files.port, method, path: urlPath, ca, checkServerIdentity: () => undefined, agent, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-length': body.length } : {}) } },
          (response) => {
            const pieces: Buffer[] = [];
            response.on('data', (piece: Buffer) => pieces.push(piece));
            response.on('end', () => {
              const text = Buffer.concat(pieces).toString('utf8');
              resolve({ status: response.statusCode ?? 0, body: String(response.headers['content-type']).startsWith('application/json') ? JSON.parse(text) : {} });
            });
          },
        );
        request.on('error', reject);
        request.end(body);
      }),
    source: (name, content = 'hello') => {
      const file = path.join(outbox, name);
      fs.writeFileSync(file, content);
      return file;
    },
  };
}

const finishBody = (...hashes: string[]) => Buffer.from(JSON.stringify({ sha256: hashes }));
const finish = (h: Rig, ticket: Ticket, body = finishBody()) => h.call('POST', `/ft/v1/transfers/${ticket.transferId}/finish`, ticket.token, body);

/** The refusal of a request that must not go through. */
async function refusal(request: Promise<unknown>): Promise<AgentError> {
  return request.then(
    () => assert.fail('the request went through'),
    (err: AgentError) => err,
  );
}

describe('how many files a phone may send', () => {
  it('a phone that sends what it announced is never refused, however many files it has', async () => {
    const h = await startRig();
    // The clock stands still, so nothing comes back by waiting: only by the files that arrived.
    for (let i = 0; i < MANY; i++) {
      const offer = await h.ask('file.offer', { name: `photo-${i}.jpg`, size: 0 });
      assert.equal((await finish(h, offer)).status, 200);
    }
    assert.equal(fs.readdirSync(h.receiveDir).filter((name) => name.startsWith('photo-')).length, MANY);
  });

  it('the same for files it takes from the computer', async () => {
    const h = await startRig();
    const source = h.source('empty.txt', '');
    for (let i = 0; i < MANY; i++) {
      const { offerId } = await h.files.offerToDevice('phone', source);
      const ticket = await h.ask('file.pull', { offerId });
      assert.equal((await finish(h, ticket)).status, 200);
    }
  });

  it('a phone that announces and sends nothing is held back, and told how long to wait', async () => {
    const h = await startRig();
    for (let i = 0; i < FILE_REQUEST_RATE.burst; i++) {
      const offer = await h.ask('file.offer', { name: 'a.bin', size: 1 });
      await h.ask('file.cancel', { transferId: offer.transferId });
    }
    const refused = await refusal(h.ask('file.offer', { name: 'a.bin', size: 1 }));
    assert.equal(refused.code, 'rate_limited');
    assert.equal(refused.retryAfterMs, FILE_REQUEST_RATE.refillMs);
    assert.deepEqual(refused.toProtocol(), { code: 'rate_limited', message: refused.message, retryAfterMs: FILE_REQUEST_RATE.refillMs });
    h.advance(refused.retryAfterMs!);
    assert.ok((await h.ask('file.offer', { name: 'a.bin', size: 1 })).token, 'after the wait it goes through');
    assert.equal((await refusal(h.ask('file.offer', { name: 'a.bin', size: 1 }))).code, 'rate_limited');
    assert.ok((await h.ask('file.offer', { name: 'a.bin', size: 1 }, 'tablet')).token, 'another device is not held back with it');
  });

  it('asking for transfers that are not there gives nothing back', async () => {
    const h = await startRig();
    const ask = () => refusal(h.ask('file.token', { transferId: crypto.randomBytes(16).toString('hex') }));
    for (let i = 0; i < FILE_REQUEST_RATE.burst; i++) assert.equal((await ask()).code, 'not_found');
    assert.equal((await ask()).code, 'rate_limited');
  });

  it('declining many files is no flood', async () => {
    const h = await startRig();
    const { offerId } = await h.files.offerToDevice('phone', h.source('a.txt'));
    putInLine(h, MANY);
    for (const id of [offerId, ...copyIds(MANY)]) await h.ask('file.cancel', { offerId: id });
    assert.equal(h.events.filter((e) => e.type === 'transfer.offerEnded' && e.outcome === 'declined').length, MANY + 1);
  });

  it('1,000 small files as fast as a phone ever sent them are not held back; a flood of files that arrive is', () => {
    let now = 0;
    const allowance = new RequestAllowance(() => now);
    const sent = (files: number, everyMs: number): number => {
      for (let i = 0; i < files; i++) {
        try {
          allowance.take();
        } catch {
          return i;
        }
        allowance.giveBack(1);
        now += everyMs;
      }
      return files;
    };
    // The most measured: 103 a second over a network, 307 with phone and computer in one machine.
    assert.equal(sent(5000, 1000 / 103), 5000);
    now += 60_000;
    assert.equal(sent(1000, 1000 / 307), 1000);
    now += 60_000;
    assert.ok(sent(5000, 1) < 2000, 'a thousand files a second go on for ever');
    assert.throws(() => allowance.take(), (err: AgentError) => err.code === 'rate_limited' && err.retryAfterMs! > 0 && err.retryAfterMs! <= FILE_REQUEST_CEILING.refillMs);
  });

  it('a phone with 16 transfers open hears when to ask again, not that its file is refused for good', async () => {
    const h = await startRig();
    for (let i = 0; i < MAX_OPEN_TRANSFERS_PER_DEVICE; i++) await h.ask('file.offer', { name: 'a.bin', size: 1 });
    const { offerId } = await h.files.offerToDevice('phone', h.source('a.txt'));
    for (const request of [h.ask('file.offer', { name: 'a.bin', size: 1 }), h.ask('file.pull', { offerId })]) {
      const refused = await refusal(request);
      assert.equal(refused.code, 'rate_limited');
      assert.ok(refused.retryAfterMs! >= 1000, `told to ask again in ${refused.retryAfterMs} ms`);
    }
  });
});

/** Ids for offers that putInLine makes. */
const copyIds = (count: number) => Array.from({ length: count }, (_, i) => i.toString(16).padStart(32, '0'));

/** Puts copies of the one offer there is behind it: many offers without opening a file for each. */
function putInLine(h: Rig, count: number): void {
  const { offers } = h.files as unknown as { offers: Map<string, { offerId: string }> };
  const [first] = offers.values();
  for (const offerId of copyIds(count)) offers.set(offerId, { ...first!, offerId });
}

describe('many files from the computer', () => {
  const offered = (h: Rig) => h.sent.map(({ message }) => message.data.offerId);

  it('every file waits its turn, and an app that lists only 64 hears of each later one again once it can', async () => {
    const h = await startRig();
    const source = h.source('a.txt');
    const offers: string[] = [];
    for (let i = 0; i < 66; i++) offers.push((await h.files.offerToDevice('phone', source)).offerId);
    assert.deepEqual(offered(h), offers);
    h.sent.length = 0;
    await h.ask('file.pull', { offerId: offers[0]! });
    await h.ask('file.cancel', { offerId: offers[1]! });
    assert.deepEqual(offered(h), [offers[64], offers[65]]);
    h.sent.length = 0;
    h.files.deviceSignedIn('phone');
    assert.deepEqual(offered(h), offers.slice(2));
  });

  it('refuses only past what the app lists, and says so', async () => {
    const h = await startRig();
    const source = h.source('a.txt');
    await h.files.offerToDevice('phone', source);
    putInLine(h, MAX_OFFERS_PER_DEVICE - 2);
    await h.files.offerToDevice('phone', source);
    await assert.rejects(h.files.offerToDevice('phone', source), /1,000 files are already waiting for that device/);
  });

  it('a file waits as long as the phone is busy with the ones before it', async () => {
    const h = await startRig();
    const source = h.source('a.txt');
    const first = await h.files.offerToDevice('phone', source);
    const second = await h.files.offerToDevice('phone', source);
    h.advance(UNSTARTED_TTL_MS - 1000);
    await h.ask('file.pull', { offerId: first.offerId });
    h.advance(UNSTARTED_TTL_MS * 6);
    h.files.sweep();
    assert.ok((await h.ask('file.pull', { offerId: second.offerId })).token, 'the second file was withdrawn while the first was on its way');
  });

  it('a file whose phone never came back goes after a day; one nobody touched after 10 minutes', async () => {
    const h = await startRig();
    const source = h.source('a.txt');
    const taken = await h.files.offerToDevice('phone', source);
    const inLine = await h.files.offerToDevice('phone', source);
    const untouched = await h.files.offerToDevice('tablet', source);
    h.advance(1000);
    await h.ask('file.pull', { offerId: taken.offerId });
    h.advance(UNSTARTED_TTL_MS);
    h.files.sweep();
    const expired = () => h.events.flatMap((e) => (e.type === 'transfer.offerEnded' && e.outcome === 'expired' ? [e.offerId] : []));
    assert.deepEqual(expired(), [untouched.offerId]);
    h.advance(OFFER_IN_LINE_TTL_MS);
    h.files.sweep();
    assert.deepEqual(expired(), [untouched.offerId, inLine.offerId]);
  });

  it('a file the phone said yes to but could not start yet stays ready for it', async () => {
    const h = await startRig();
    const { offerId } = await h.files.offerToDevice('phone', h.source('a.txt'));
    const ticket = await h.ask('file.pull', { offerId });
    h.advance(UNSTARTED_TTL_MS * 3);
    h.files.sweep();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok((await h.ask('file.token', { transferId: ticket.transferId })).token);
  });
});

describe('files that wait for a phone while the computer is restarted', () => {
  async function restarted(root: string, now = 0): Promise<Rig> {
    await stop?.();
    return startRig(now === 0 ? {} : { now: () => now }, root);
  }
  const saved = (root: string) => fs.readdirSync(path.join(root, 'home', 'transfers')).filter((name) => name.endsWith('.offer')).length;

  it('are offered again in their order, and can be taken under the name the phone knows', async () => {
    const root = tempDir('authdeck-many-');
    let h = await startRig({}, root);
    const offers: string[] = [];
    for (const name of ['1.txt', '2.txt', '3.txt', '4.txt']) offers.push((await h.files.offerToDevice('phone', h.source(name))).offerId);
    await h.ask('file.pull', { offerId: offers[0] });
    await h.ask('file.cancel', { offerId: offers[1] });
    h = await restarted(root);
    assert.deepEqual(h.events.map((e) => e.type === 'transfer.offered' && e.name), ['3.txt', '4.txt'], 'the computer lists them again');
    h.files.deviceSignedIn('phone');
    assert.deepEqual(h.sent.map(({ message }) => (message.data as { offerId: string }).offerId), offers.slice(2));
    assert.equal((await h.ask('file.pull', { offerId: offers[2] })).name, '3.txt');
    assert.equal((await refusal(h.ask('file.pull', { offerId: offers[1] }))).code, 'not_found', 'declined');
    assert.equal((await refusal(h.ask('file.pull', { offerId: offers[3] }, 'tablet'))).code, 'not_found');
    h.files.deviceUnpaired('phone');
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(saved(root), 0);
  });

  it('but not one that was changed meanwhile, nor one that has waited for a day; the others have ten minutes again', async () => {
    const root = tempDir('authdeck-many-');
    let h = await startRig({}, root);
    const { offerId } = await h.files.offerToDevice('phone', h.source('a.txt'));
    const changed = await h.files.offerToDevice('phone', h.source('b.txt'));
    h.source('b.txt', 'something else');
    const start = 1_700_000_000_000;
    h = await restarted(root, start + OFFER_IN_LINE_TTL_MS - 1);
    assert.equal((await refusal(h.ask('file.pull', { offerId: changed.offerId }))).code, 'not_found');
    h.files.sweep();
    assert.equal((await h.ask('file.pull', { offerId })).name, 'a.txt');
    await h.files.offerToDevice('phone', h.source('c.txt'));
    h = await restarted(root, start + 3 * OFFER_IN_LINE_TTL_MS);
    assert.deepEqual([h.events, saved(root)], [[], 0]);
  });

  it('one opened right before, whose reply the phone never heard, is the same transfer when it asks again', async () => {
    const root = tempDir('authdeck-many-');
    let h = await startRig({}, root);
    const { offerId } = await h.files.offerToDevice('phone', h.source('a.txt', ''));
    const pulled = await h.ask('file.pull', { offerId });
    const photo = { name: 'b.jpg', size: 4, requestId: 'send-1' };
    const offered = await h.ask('file.offer', photo);
    h = await restarted(root);
    const again = await h.ask('file.pull', { offerId });
    assert.equal(again.transferId, pulled.transferId);
    assert.equal((await refusal(h.ask('file.pull', { offerId }, 'tablet'))).code, 'not_found');
    assert.notEqual((await h.ask('file.offer', photo, 'tablet')).transferId, offered.transferId);
    assert.equal((await h.ask('file.offer', photo)).transferId, offered.transferId);
    assert.equal((await finish(h, again)).status, 200);
    assert.equal((await refusal(h.ask('file.pull', { offerId }))).code, 'not_found');
  });

  it('a half-received file that was deleted meanwhile ends with a reason, and does not fail for ever', async () => {
    const root = tempDir('authdeck-many-');
    let h = await startRig({}, root);
    const content = Buffer.alloc(MIB + 1, 'x');
    const offer = await h.ask('file.offer', { name: 'a.bin', size: content.length, chunkSize: MIB });
    await h.call('PUT', `/ft/v1/transfers/${offer.transferId}/chunks/0`, offer.token, content.subarray(0, MIB));
    await stop?.();
    fs.unlinkSync(path.join(h.receiveDir, '.authdeck-partial', `${offer.transferId}.part`));
    h = await restarted(root);
    const { token } = await h.ask('file.token', { transferId: offer.transferId });
    const reply = await h.call('PUT', `/ft/v1/transfers/${offer.transferId}/chunks/1`, token, content.subarray(MIB));
    assert.deepEqual([reply.status, reply.body.error], [409, 'part_replaced']);
    assert.equal((await refusal(h.ask('file.token', { transferId: offer.transferId }))).code, 'not_found', 'so the phone sends it from the start');
  });

  it('a damaged or foreign record of one is dropped', async () => {
    const root = tempDir('authdeck-many-');
    let h = await startRig({}, root);
    const { offerId } = await h.files.offerToDevice('phone', h.source('a.txt'));
    const file = path.join(root, 'home', 'transfers', `${offerId}.offer`);
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...record, name: '../a.txt' }));
    fs.writeFileSync(path.join(path.dirname(file), `${'e'.repeat(32)}.offer`), JSON.stringify(record));
    fs.writeFileSync(path.join(path.dirname(file), `${'f'.repeat(32)}.offer`), '{');
    h = await restarted(root);
    assert.deepEqual([h.events, saved(root)], [[], 0]);
  });
});

describe('an offer whose reply was lost', () => {
  const file = { name: 'a.txt', size: 5, requestId: 'send-one' };

  it('is answered again with the same transfer until the phone begins it, and takes no second place', async () => {
    const h = await startRig();
    const lost = await h.ask('file.offer', file);
    h.advance(UNSTARTED_TTL_MS - 1);
    const again = await h.ask('file.offer', file);
    assert.deepEqual([again.transferId, again.name, again.size, again.chunkSize], [lost.transferId, 'a.txt', 5, lost.chunkSize]);
    h.advance(UNSTARTED_TTL_MS - 1);
    h.files.sweep();
    assert.ok((await h.ask('file.token', { transferId: lost.transferId })).token, 'its ten minutes start over');

    assert.equal((await h.call('GET', `/ft/v1/transfers/${again.transferId}`, again.token)).status, 200);
    assert.notEqual((await h.ask('file.offer', file)).transferId, again.transferId, 'one the phone has begun is not given out twice');
  });

  it('so a Wi-Fi that keeps dropping never uses up the phone’s places', async () => {
    const h = await startRig();
    for (let i = 0; i < MAX_OPEN_TRANSFERS_PER_DEVICE + 4; i++) await h.ask('file.offer', file);
    const { transferId } = await h.ask('file.offer', file);
    assert.ok((await h.ask('file.offer', { name: 'b.txt', size: 5, requestId: 'send-two' })).token);
    await h.ask('file.cancel', { transferId });
    assert.notEqual((await h.ask('file.offer', file)).transferId, transferId, 'a cancelled one is gone');
  });

  it('only for the same file of the same phone; one that changed meanwhile takes the place of the old one', async () => {
    const h = await startRig({ freeBytes: async () => 256 * MIB + 9 });
    const first = await h.ask('file.offer', file);
    const changed = await h.ask('file.offer', { ...file, size: 9 });
    assert.notEqual(changed.transferId, first.transferId);
    assert.equal(changed.size, 9, 'the room of the old one is free again');
    assert.equal((await refusal(h.ask('file.token', { transferId: first.transferId }))).code, 'not_found');
    await h.ask('file.cancel', { transferId: changed.transferId });

    const mine = await h.ask('file.offer', { ...file, size: 1 });
    assert.notEqual((await h.ask('file.offer', { ...file, size: 1 }, 'tablet')).transferId, mine.transferId);
    assert.notEqual((await h.ask('file.offer', { name: 'a.txt', size: 1 })).transferId, mine.transferId, 'an app before 0.6.1 names no request');
    assert.equal((await refusal(h.ask('file.offer', { ...file, requestId: 'x'.repeat(65) }))).code, 'bad_request');
  });
});

describe('a pull whose reply was lost', () => {
  it('is answered again with the same transfer until the phone begins it, and to nobody else', async () => {
    const h = await startRig();
    const { offerId } = await h.files.offerToDevice('phone', h.source('a.txt', ''));
    const lost = await h.ask('file.pull', { offerId });
    const again = await h.ask('file.pull', { offerId });
    assert.deepEqual([again.transferId, again.name, again.size], [lost.transferId, 'a.txt', 0]);
    assert.equal((await refusal(h.ask('file.pull', { offerId }, 'tablet'))).code, 'not_found');
    assert.equal(h.events.filter((e) => e.type === 'transfer.offerEnded').length, 1);

    assert.equal((await h.call('GET', `/ft/v1/transfers/${again.transferId}`, again.token)).status, 200);
    assert.equal((await refusal(h.ask('file.pull', { offerId }))).code, 'not_found', 'an offer is pulled once');
    assert.equal((await finish(h, again)).status, 200);
    assert.equal((await refusal(h.ask('file.pull', { offerId }))).code, 'not_found');
  });

  it('a phone that never heard the reply cancels by the offer, and nothing stays open', async () => {
    const h = await startRig();
    const { offerId } = await h.files.offerToDevice('phone', h.source('a.txt'));
    const { transferId } = await h.ask('file.pull', { offerId });
    await h.ask('file.cancel', { offerId }, 'tablet');
    assert.ok((await h.ask('file.token', { transferId })).token, "another device can't cancel it");
    await h.ask('file.cancel', { offerId });
    assert.equal((await refusal(h.ask('file.token', { transferId }))).code, 'not_found');
    assert.equal(h.events.filter((e) => e.type === 'transfer.ended' && e.outcome === 'cancelled').length, 1);
  });
});

describe('a finish whose reply was lost', () => {
  it('an upload is placed once, and the phone hears the same answer when it asks again', async () => {
    const h = await startRig();
    const content = Buffer.from('the only copy');
    const offer = await h.ask('file.offer', { name: 'a.txt', size: content.length });
    await h.call('PUT', `/ft/v1/transfers/${offer.transferId}/chunks/0`, offer.token, content);
    const first = await finish(h, offer, finishBody(sha(content)));
    assert.deepEqual(first, { status: 200, body: { savedAs: 'a.txt', size: content.length } });
    assert.deepEqual(await finish(h, offer, finishBody(sha(content))), first, 'asked again with the same token');

    // The app was closed meanwhile: it asks for a fresh token, looks how far it got, and finishes.
    const fresh = await h.ask('file.token', { transferId: offer.transferId });
    const status = await h.call('GET', `/ft/v1/transfers/${offer.transferId}`, fresh.token);
    assert.deepEqual([status.status, status.body.chunks], [200, [{ index: 0, sha256: sha(content) }]]);
    assert.deepEqual(await finish(h, fresh, finishBody(sha(content))), first);
    assert.deepEqual(fs.readdirSync(h.receiveDir).filter((name) => name.endsWith('.txt')), ['a.txt']);
    assert.equal(h.events.filter((e) => e.type === 'transfer.ended').length, 1);
  });

  describe('and then the computer was restarted', () => {
    const content = Buffer.from('the only copy');
    const files = (h: Rig) => fs.readdirSync(h.receiveDir).filter((name) => name.endsWith('.txt')).sort();
    async function sent(h: Rig, name = 'a.txt'): Promise<Ticket> {
      const offer = await h.ask('file.offer', { name, size: content.length });
      await h.call('PUT', `/ft/v1/transfers/${offer.transferId}/chunks/0`, offer.token, content);
      return offer;
    }
    async function restarted(root: string, overrides: Partial<FileTransfersDeps> = {}): Promise<Rig> {
      await stop?.();
      return startRig(overrides, root);
    }
    const asksAgain = async (h: Rig, { transferId }: Ticket) => finish(h, await h.ask('file.token', { transferId }), finishBody(sha(content)));

    it('the phone still hears that its file is there, under the name it has', async () => {
      const root = tempDir('authdeck-many-');
      let h = await startRig({}, root);
      const offers = [await sent(h), await sent(h)];
      for (const offer of offers) await finish(h, offer, finishBody(sha(content)));
      h = await restarted(root);
      assert.deepEqual(await asksAgain(h, offers[1]!), { status: 200, body: { savedAs: 'a (1).txt', size: content.length } });
      assert.deepEqual(await asksAgain(h, offers[0]!), { status: 200, body: { savedAs: 'a.txt', size: content.length } });
      assert.deepEqual(files(h), ['a (1).txt', 'a.txt']);
    });

    it('also when it ended between putting the file in its place and noting it', async () => {
      const root = tempDir('authdeck-many-');
      let h = await startRig({}, root);
      const offer = await sent(h);
      await stop?.();
      fs.renameSync(path.join(h.receiveDir, '.authdeck-partial', `${offer.transferId}.part`), path.join(h.receiveDir, 'a.txt'));
      h = await restarted(root);
      assert.deepEqual(await asksAgain(h, offer), { status: 200, body: { savedAs: 'a.txt', size: content.length } });
      assert.deepEqual(files(h), ['a.txt']);
    });

    it('a file the person moved away, another file of that name, or another phone gets no such answer', async () => {
      const root = tempDir('authdeck-many-');
      let h = await startRig({}, root);
      const [moved, kept] = [await sent(h, 'moved.txt'), await sent(h, 'kept.txt')];
      for (const offer of [moved, kept]) await finish(h, offer, finishBody(sha(content)));
      fs.renameSync(path.join(h.receiveDir, 'moved.txt'), path.join(root, 'elsewhere.txt'));
      fs.writeFileSync(path.join(h.receiveDir, 'moved.txt'), content);
      h = await restarted(root);
      assert.equal((await refusal(h.ask('file.token', { transferId: moved.transferId }))).code, 'not_found');
      assert.equal((await refusal(h.ask('file.token', { transferId: kept.transferId }, 'tablet'))).code, 'not_found');
      h.files.deviceUnpaired('phone');
      assert.equal((await refusal(h.ask('file.token', { transferId: kept.transferId }))).code, 'not_found');
    });

    it('such records take none of the places of the phone, and go after a day', async () => {
      const root = tempDir('authdeck-many-');
      let h = await startRig({}, root);
      for (let i = 0; i < MAX_OPEN_TRANSFERS_PER_DEVICE + 1; i++) await finish(h, await sent(h, `${i}.txt`), finishBody(sha(content)));
      h = await restarted(root);
      await sent(h);
      const records = () => fs.readdirSync(path.join(root, 'home', 'transfers')).length;
      assert.equal(records(), MAX_OPEN_TRANSFERS_PER_DEVICE + 2);
      h.advance(24 * 60 * 60 * 1000);
      h.files.sweep();
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(records(), 1);
    });

    it('only the newest hundred stay on disk, so that a day of many files does not slow the next start', async () => {
      const dropped: string[] = [];
      const finished = new FinishedTransfers(() => 0, (id) => dropped.push(id));
      for (let i = 0; i < 103; i++) finished.add({ id: `up-${i}`, deviceId: 'phone', direction: 'upload', chunkSha256: [] } as unknown as UploadRecord, { size: 0 });
      assert.deepEqual(dropped, ['up-0', 'up-1', 'up-2']);
      assert.ok(finished.get('up-0'), 'the others are remembered until the agent ends');
      finished.forgetDevice('phone');
      assert.equal(new Set(dropped).size, 103);
      assert.equal(dropped.length, 103);
    });

    it('a restart in the middle of putting a file in its place leaves it there once', async () => {
      const root = tempDir('authdeck-many-');
      let isMarking = () => {};
      const marking = new Promise<void>((resolve) => (isMarking = resolve));
      let h = await startRig({ platform: 'windows', markReceived: async () => { isMarking(); await new Promise((resolve) => setTimeout(resolve, 100)); } }, root);
      const offer = await sent(h);
      void finish(h, offer, finishBody(sha(content))).catch(() => undefined);
      await marking;
      await stop?.();
      assert.deepEqual(files(h), ['a.txt'], 'it is there when the program has ended');
      h = await restarted(root);
      assert.equal((await asksAgain(h, offer)).status, 200);
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.deepEqual(files(h), ['a.txt']);
    });
  });

  it('two finishes at the same moment both hear that the file is there', async () => {
    const h = await startRig({ markReceived: () => new Promise((resolve) => setTimeout(resolve, 100)) });
    const offer = await h.ask('file.offer', { name: 'a.txt', size: 0 });
    const replies = await Promise.all([finish(h, offer), finish(h, offer)]);
    assert.deepEqual(replies.map((reply) => reply.body), [{ savedAs: 'a.txt', size: 0 }, { savedAs: 'a.txt', size: 0 }]);
  });

  it('a download that is complete on the phone counts as complete when it asks again', async () => {
    const h = await startRig();
    const { offerId } = await h.files.offerToDevice('phone', h.source('a.txt', ''));
    const ticket = await h.ask('file.pull', { offerId });
    const first = await finish(h, ticket);
    assert.deepEqual(first, { status: 200, body: { size: 0 } });
    assert.deepEqual(await finish(h, ticket), first);
    const fresh = await h.ask('file.token', { transferId: ticket.transferId });
    assert.equal((await h.call('GET', `/ft/v1/transfers/${ticket.transferId}`, fresh.token)).status, 200);
    assert.deepEqual(await finish(h, fresh), first);
  });

  it('the used token is good for nothing else, and nobody else hears the answer', async () => {
    const h = await startRig();
    const content = crypto.randomBytes(16);
    const offer = await h.ask('file.offer', { name: 'a.bin', size: content.length, chunkSize: MIB });
    const other = await h.ask('file.offer', { name: 'b.bin', size: 0 });
    const tablets = await h.ask('file.offer', { name: 'c.bin', size: 0 }, 'tablet');
    await h.call('PUT', `/ft/v1/transfers/${offer.transferId}/chunks/0`, offer.token, content);
    assert.equal((await finish(h, offer, finishBody(sha(content)))).status, 200);
    const base = `/ft/v1/transfers/${offer.transferId}`;
    assert.equal((await h.call('GET', base, offer.token)).body.error, 'token_used');
    assert.equal((await h.call('PUT', `${base}/chunks/0`, offer.token, content)).body.error, 'token_used');
    await finish(h, other);
    assert.equal((await finish(h, { transferId: offer.transferId, token: other.token })).body.error, 'token_used');
    assert.equal((await finish(h, { transferId: offer.transferId, token: tablets.token })).body.error, 'token_wrong_transfer');
    assert.equal((await refusal(h.ask('file.token', { transferId: offer.transferId }, 'tablet'))).code, 'not_found');
    // A fresh token shows how it ended, and takes nothing more.
    const fresh = await h.ask('file.token', { transferId: offer.transferId });
    assert.equal((await h.call('PUT', `${base}/chunks/0`, fresh.token, content)).body.error, 'transfer_unknown');
    h.paired.delete('phone');
    h.files.deviceUnpaired('phone');
    assert.equal((await finish(h, offer)).status, 403);
    assert.equal((await finish(h, fresh)).status, 403);
  });

  it('is forgotten after a day', async () => {
    const h = await startRig();
    const offer = await h.ask('file.offer', { name: 'a.txt', size: 0 });
    await finish(h, offer);
    h.advance(24 * 60 * 60 * 1000);
    h.files.sweep();
    assert.equal((await refusal(h.ask('file.token', { transferId: offer.transferId }))).code, 'not_found');
  });
});

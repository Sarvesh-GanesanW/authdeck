/** Unit tests for the file-transfer pieces: names, tokens, records, free space, clean-up, quarantine marks, certificate, progress, limits. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { CERT_FILE, KEY_FILE, loadOrCreateIdentity, spkiSha256 } from '../../src/transfer/cert';
import { removeStaleParts, STALE_PART_MS } from '../../src/transfer/cleanup';
import { ConnectionLimits, MAX_SOCKETS, MAX_SOCKETS_PER_DEVICE, MAX_UNPROVEN_PER_ADDRESS } from '../../src/transfer/connections';
import { candidateName, InvalidNameError, placeWithoutOverwrite, sanitizeName } from '../../src/transfer/names';
import { ProgressReporter, type TransferProgress } from '../../src/transfer/progress';
import { markReceived, quarantineValue } from '../../src/transfer/quarantine';
import {
  chunkLength,
  doneBytes,
  isValidChunkSize,
  PARTIAL_DIR,
  partFileFor,
  preallocatePart,
  reopenPart,
  TransferStore,
  UnsafePartialDirError,
  type UploadRecord,
} from '../../src/transfer/records';
import { checkSpace, FREE_SPACE_RESERVE, promisedBytes } from '../../src/transfer/space';
import { TOKEN_IDLE_MS, TOKEN_LIFETIME_MS, TOKEN_PREFIX, TokenStore } from '../../src/transfer/tokens';
import { tempDir } from './helpers';

const MIB = 1024 * 1024;

function upload(overrides: Partial<UploadRecord> = {}): UploadRecord {
  const size = overrides.size ?? 3 * MIB;
  const chunkSize = overrides.chunkSize ?? MIB;
  const id = overrides.id ?? crypto.randomBytes(16).toString('hex');
  return {
    id,
    direction: 'upload',
    deviceId: 'phone',
    name: 'a.bin',
    size,
    chunkSize,
    chunkSha256: new Array(Math.ceil(size / chunkSize)).fill(null),
    createdAt: 1,
    startedAt: null,
    activeAt: 1,
    receiveDir: '/recv',
    partFile: `/recv/.authdeck-partial/${id}.part`,
    partIdentity: { dev: '1', ino: '2' },
    partPrivate: true,
    ...overrides,
  };
}

describe('names', () => {
  it('a name with path parts becomes one plain name', () => {
    assert.equal(sanitizeName('../../etc/passwd'), '_.._etc_passwd');
    assert.equal(sanitizeName('..\\..\\boot.ini'), '_.._boot.ini');
    assert.equal(sanitizeName('/abs/path.txt'), '_abs_path.txt');
    assert.equal(sanitizeName('C:\\Windows\\win.ini'), 'C__Windows_win.ini');
  });

  it('dot names, control and format characters and Windows device names are made harmless', () => {
    assert.throws(() => sanitizeName('..'), InvalidNameError);
    assert.throws(() => sanitizeName(' . '), InvalidNameError);
    assert.throws(() => sanitizeName(''), InvalidNameError);
    assert.equal(sanitizeName('.hidden'), 'hidden');
    assert.equal(sanitizeName('a\u0000b\nc.txt'), 'a_b_c.txt');
    assert.equal(sanitizeName('invoice\u202Etxt.exe'), 'invoice_txt.exe');
    assert.equal(sanitizeName('CON.txt'), '_CON.txt');
    assert.equal(sanitizeName('lpt1'), '_lpt1');
    assert.equal(sanitizeName('trailing. '), 'trailing');
  });

  it('C1 controls and line or paragraph separators are replaced too', () => {
    assert.equal(sanitizeName('a\u0085b.txt'), 'a_b.txt');
    assert.equal(sanitizeName('a\u009bb.txt'), 'a_b.txt');
    assert.equal(sanitizeName('line\u2028two\u2029.txt'), 'line_two_.txt');
  });

  it('a Windows device name with spaces or dots before the extension is still caught', () => {
    assert.equal(sanitizeName('CON .txt'), '_CON .txt');
    assert.equal(sanitizeName('NUL .tar.gz'), '_NUL .tar.gz');
    assert.equal(sanitizeName('aux. .log'), '_aux. .log');
    assert.equal(sanitizeName('console.txt'), 'console.txt');
  });

  it('long names are cut on a character boundary under 240 bytes', () => {
    const name = sanitizeName('é'.repeat(300) + '.txt');
    assert.ok(Buffer.byteLength(name) <= 240);
    assert.ok(!name.includes('\uFFFD'));
  });

  it('collision names count up before the extension', () => {
    assert.equal(candidateName('photo.jpg', 0), 'photo.jpg');
    assert.equal(candidateName('photo.jpg', 1), 'photo (1).jpg');
    assert.equal(candidateName('archive.tar.gz', 2), 'archive.tar (2).gz');
    assert.equal(candidateName('README', 1), 'README (1)');
  });

  it('placing a file never replaces one that exists', async () => {
    const folder = tempDir();
    fs.writeFileSync(path.join(folder, 'a.txt'), 'old');
    fs.writeFileSync(path.join(folder, 'a (1).txt'), 'older');
    const part = path.join(folder, 'x.part');
    fs.writeFileSync(part, 'new');
    assert.equal(await placeWithoutOverwrite(part, folder, 'a.txt'), 'a (2).txt');
    assert.equal(fs.readFileSync(path.join(folder, 'a.txt'), 'utf8'), 'old');
    assert.equal(fs.readFileSync(path.join(folder, 'a (1).txt'), 'utf8'), 'older');
    assert.equal(fs.readFileSync(path.join(folder, 'a (2).txt'), 'utf8'), 'new');
    assert.equal(fs.existsSync(part), false);
  });

  it('a planted symlink at the name is not followed: the file takes the next name', async (t) => {
    if (process.platform === 'win32') return t.skip('symlinks need admin on Windows');
    const folder = tempDir();
    const outside = path.join(tempDir(), 'victim.txt');
    fs.writeFileSync(outside, 'keep');
    fs.symlinkSync(outside, path.join(folder, 'a.txt'));
    const part = path.join(folder, 'x.part');
    fs.writeFileSync(part, 'new');
    assert.equal(await placeWithoutOverwrite(part, folder, 'a.txt'), 'a (1).txt');
    assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
  });
});

describe('tokens', () => {
  function store() {
    let now = 1_000;
    const tokens = new TokenStore({ idleMs: 100, lifetimeMs: 1_000 }, () => now);
    return { tokens, advance: (ms: number) => (now += ms) };
  }

  it('the product lifetimes are 15 idle minutes and 24 hours', () => {
    assert.equal(TOKEN_IDLE_MS, 15 * 60 * 1000);
    assert.equal(TOKEN_LIFETIME_MS, 24 * 60 * 60 * 1000);
  });

  it('a token works for its own transfer only', () => {
    const { tokens } = store();
    const token = tokens.issue({ transferId: 't1', deviceId: 'd1' });
    assert.ok(token.startsWith(TOKEN_PREFIX));
    assert.equal(Buffer.from(token.slice(TOKEN_PREFIX.length), 'base64url').length, 32);
    assert.deepEqual(tokens.check(token, 't1'), { ok: true, grant: { transferId: 't1', deviceId: 'd1' } });
    assert.deepEqual(tokens.check(token, 't2'), { ok: false, refusal: 'token_wrong_transfer' });
    assert.deepEqual(tokens.check(undefined, 't1'), { ok: false, refusal: 'token_missing' });
    assert.deepEqual(tokens.check(`${TOKEN_PREFIX}forged`, 't1'), { ok: false, refusal: 'token_unknown' });
  });

  it('use keeps a token alive; a quiet spell or the hard deadline ends it', () => {
    const { tokens, advance } = store();
    const token = tokens.issue({ transferId: 't1', deviceId: 'd1' });
    for (let step = 0; step < 11; step++) {
      advance(90);
      assert.equal(tokens.check(token, 't1').ok, true);
    }
    advance(90);
    assert.deepEqual(tokens.check(token, 't1'), { ok: false, refusal: 'token_expired' });
    const quiet = tokens.issue({ transferId: 't1', deviceId: 'd1' });
    advance(100);
    assert.deepEqual(tokens.check(quiet, 't1'), { ok: false, refusal: 'token_expired' });
  });

  it('an unpaired device\'s tokens are refused as such, others still work', () => {
    const { tokens } = store();
    const mine = tokens.issue({ transferId: 't1', deviceId: 'd1' });
    const theirs = tokens.issue({ transferId: 't2', deviceId: 'd2' });
    tokens.revokeDevice('d1');
    assert.deepEqual(tokens.check(mine, 't1'), { ok: false, refusal: 'device_unpaired' });
    assert.equal(tokens.check(theirs, 't2').ok, true);
  });

  it('a finished transfer refuses its tokens as used; a sweep forgets dead ones', () => {
    const { tokens, advance } = store();
    const token = tokens.issue({ transferId: 't1', deviceId: 'd1' });
    tokens.revokeTransfer('t1');
    assert.deepEqual(tokens.check(token, 't1'), { ok: false, refusal: 'token_used' });
    advance(1_000);
    tokens.sweep();
    assert.deepEqual(tokens.check(token, 't1'), { ok: false, refusal: 'token_unknown' });
  });
});

describe('records', () => {
  it('chunk sizes, lengths and done bytes', () => {
    assert.equal(isValidChunkSize(MIB), true);
    assert.equal(isValidChunkSize(64 * MIB), true);
    assert.equal(isValidChunkSize(MIB - 1), false);
    assert.equal(isValidChunkSize(64 * MIB + 1), false);
    assert.equal(isValidChunkSize('16777216'), false);
    const record = upload({ size: 2 * MIB + 10 });
    assert.equal(chunkLength(record, 2), 10);
    record.chunkSha256[2] = 'a'.repeat(64);
    record.chunkSha256[0] = 'b'.repeat(64);
    assert.equal(doneBytes(record), MIB + 10);
  });

  it('records survive a restart; damaged or foreign files are dropped', async () => {
    const home = tempDir();
    const store = new TransferStore(home);
    const record = upload();
    await store.add(record);
    record.chunkSha256[1] = 'c'.repeat(64);
    await store.save(record);
    fs.writeFileSync(path.join(home, 'transfers', `${'f'.repeat(32)}.json`), '{not json');
    fs.writeFileSync(path.join(home, 'transfers', `${'e'.repeat(32)}.json`), JSON.stringify({ ...record, id: 'e'.repeat(32), size: -1 }));
    const skipped: string[] = [];
    const again = new TransferStore(home, (file) => skipped.push(file));
    assert.deepEqual(again.get(record.id), record);
    assert.equal(again.all().length, 1);
    assert.equal(skipped.length, 2);
    assert.deepEqual(fs.readdirSync(path.join(home, 'transfers')), [`${record.id}.json`]);
    await again.remove(record.id);
    assert.equal(new TransferStore(home).all().length, 0);
  });

  it('a record file is owner-only, and so is the partial folder and .part', async (t) => {
    if (process.platform === 'win32') return t.skip('POSIX modes');
    const home = tempDir();
    const store = new TransferStore(home);
    const record = upload();
    await store.add(record);
    assert.equal(fs.statSync(path.join(home, 'transfers', `${record.id}.json`)).mode & 0o777, 0o600);
    const part = partFileFor(tempDir(), record.id);
    await (await preallocatePart(part, 5 * MIB)).handle.close();
    assert.equal(fs.statSync(part).size, 5 * MIB);
    assert.equal(fs.statSync(part).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(part)).mode & 0o777, 0o700);
    await assert.rejects(preallocatePart(part, 1), { code: 'EEXIST' });
  });
});

describe('the partial folder and .part', () => {
  it('a link at .authdeck-partial is refused, and nothing is written through it', async (t) => {
    if (process.platform === 'win32') return t.skip('symlinks need privilege on Windows');
    const receiveDir = tempDir();
    const elsewhere = tempDir();
    fs.symlinkSync(elsewhere, path.join(receiveDir, PARTIAL_DIR));
    await assert.rejects(preallocatePart(partFileFor(receiveDir, 'a'.repeat(32)), MIB), UnsafePartialDirError);
    assert.deepEqual(fs.readdirSync(elsewhere), []);
  });

  it('a partial folder others can write in is refused where the volume keeps permissions', async (t) => {
    if (process.platform === 'win32') return t.skip('POSIX modes');
    const receiveDir = tempDir();
    const folder = path.join(receiveDir, PARTIAL_DIR);
    fs.mkdirSync(folder);
    fs.chmodSync(folder, 0o777);
    const part = partFileFor(receiveDir, 'b'.repeat(32));
    await assert.rejects(preallocatePart(part, MIB), /Delete that folder/);
    assert.equal(fs.existsSync(part), false, 'the refused .part is removed');
    fs.chmodSync(folder, 0o700);
    await (await preallocatePart(part, MIB)).handle.close();
  });

  it('after a restart, a .part swapped for a link or another file is refused', async (t) => {
    if (process.platform === 'win32') return t.skip('symlinks need privilege on Windows');
    const receiveDir = tempDir();
    const part = partFileFor(receiveDir, 'c'.repeat(32));
    const created = await preallocatePart(part, MIB);
    await created.handle.close();
    await (await reopenPart(part, created.identity)).close();

    const victim = path.join(tempDir(), 'victim');
    fs.writeFileSync(victim, 'secret');
    fs.rmSync(part);
    fs.symlinkSync(victim, part);
    await assert.rejects(reopenPart(part, created.identity), { code: 'ELOOP' });

    fs.rmSync(part);
    fs.writeFileSync(part, Buffer.alloc(MIB));
    await assert.rejects(reopenPart(part, created.identity), UnsafePartialDirError);
  });
});

describe('free space', () => {
  it('counts what open uploads will still write', () => {
    const half = upload({ size: 4 * MIB });
    half.chunkSha256[0] = 'a'.repeat(64);
    half.chunkSha256[1] = 'a'.repeat(64);
    const download = { ...upload({ size: 100 * MIB }), direction: 'download' as const, sourcePath: '/x', sourceMtimeMs: 1 };
    assert.equal(promisedBytes([half, download as never]), 2 * MIB);
  });

  it('a second big offer is refused when the first one already took the room', () => {
    const free = 10 * 1024 * MIB;
    const first = upload({ size: 6 * 1024 * MIB, chunkSize: 16 * MIB });
    assert.deepEqual(checkSpace(6 * 1024 * MIB, free, []), { ok: true });
    const second = checkSpace(6 * 1024 * MIB, free, [first]);
    assert.deepEqual(second, { ok: false, needed: 6 * 1024 * MIB + FREE_SPACE_RESERVE, free: 4 * 1024 * MIB });
  });

  it('the reserve is always left free', () => {
    assert.equal(checkSpace(MIB, MIB + FREE_SPACE_RESERVE, []).ok, true);
    assert.equal(checkSpace(MIB + 1, MIB + FREE_SPACE_RESERVE, []).ok, false);
  });
});

describe('clean-up', () => {
  it('deletes .part files idle for a week, keeping open ones, newer ones and other files', async () => {
    const receiveDir = tempDir();
    const partial = path.join(receiveDir, '.authdeck-partial');
    fs.mkdirSync(partial);
    const now = Date.now();
    const old = new Date(now - STALE_PART_MS - 1000);
    const partName = (): string => `${crypto.randomBytes(16).toString('hex')}.part`;
    const files = { stale: partName(), kept: partName(), fresh: partName(), other: 'notes.txt' };
    for (const name of Object.values(files)) fs.writeFileSync(path.join(partial, name), 'x');
    for (const name of [files.stale, files.kept, files.other]) fs.utimesSync(path.join(partial, name), old, old);
    const removed = await removeStaleParts(receiveDir, now, new Set([path.join(partial, files.kept)]));
    assert.equal(removed, 1);
    assert.deepEqual(fs.readdirSync(partial).sort(), [files.kept, files.fresh, files.other].sort());
  });

  it('a receive folder never used has nothing to clean', async () => {
    assert.equal(await removeStaleParts(path.join(tempDir(), 'missing'), Date.now(), new Set()), 0);
  });
});

describe('quarantine marks', () => {
  it('macOS runs xattr with plain arguments: no shell, the file last', async () => {
    const calls: [string, string[]][] = [];
    await markReceived('/Users/ada/Downloads/AuthDeck/a; rm -rf ~.txt', { platform: 'macos', now: () => 1_700_000_000_000, run: async (file, args) => void calls.push([file, args]) });
    assert.equal(calls.length, 1);
    const [file, args] = calls[0]!;
    assert.equal(file, '/usr/bin/xattr');
    assert.deepEqual(args.slice(0, 2), ['-w', 'com.apple.quarantine']);
    assert.match(args[2]!, /^0081;6553f100;AuthDeck Agent;[0-9A-F-]{36}$/);
    assert.equal(args[3], '/Users/ada/Downloads/AuthDeck/a; rm -rf ~.txt');
  });

  it('Windows writes a Zone.Identifier stream with ZoneId=3', async () => {
    const writes: [string, string][] = [];
    await markReceived('C:\\Users\\Ada\\Downloads\\AuthDeck\\a.exe', { platform: 'windows', now: Date.now, writeStream: async (file, text) => void writes.push([file, text]) });
    assert.deepEqual(writes, [['C:\\Users\\Ada\\Downloads\\AuthDeck\\a.exe:Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n']]);
  });

  it('Linux has no mark and calls nothing', async () => {
    await markReceived('/home/ada/a', { platform: 'linux', now: Date.now, run: async () => assert.fail('ran'), writeStream: async () => assert.fail('wrote') });
  });

  it('the quarantine value has the time in hex seconds', () => {
    assert.equal(quarantineValue(16_000, 'ID'), '0081;10;AuthDeck Agent;ID');
  });
});

describe('certificate', () => {
  it('is made once, owner-only, self-signed P-256, and its pin is stable', () => {
    const home = tempDir();
    const first = loadOrCreateIdentity(home);
    const second = loadOrCreateIdentity(home);
    assert.equal(second.spkiSha256, first.spkiSha256);
    assert.match(first.spkiSha256, /^[0-9a-f]{64}$/);
    const certificate = new crypto.X509Certificate(first.certPem);
    assert.equal(certificate.verify(certificate.publicKey), true);
    assert.equal(certificate.publicKey.asymmetricKeyDetails?.namedCurve, 'prime256v1');
    assert.equal(spkiSha256(certificate.publicKey), first.spkiSha256);
    assert.equal(certificate.ca, false);
    if (process.platform !== 'win32') {
      for (const file of [KEY_FILE, CERT_FILE]) assert.equal(fs.statSync(path.join(home, file)).mode & 0o777, 0o600);
    }
  });

  it('a key others can read is refused', (t) => {
    if (process.platform === 'win32') return t.skip('POSIX modes');
    const home = tempDir();
    loadOrCreateIdentity(home);
    fs.chmodSync(path.join(home, KEY_FILE), 0o644);
    assert.throws(() => loadOrCreateIdentity(home), /must be 600/);
  });

  it('a certificate that does not match the key is refused', () => {
    const home = tempDir();
    const other = tempDir();
    loadOrCreateIdentity(home);
    loadOrCreateIdentity(other);
    fs.copyFileSync(path.join(other, CERT_FILE), path.join(home, CERT_FILE));
    assert.throws(() => loadOrCreateIdentity(home), /does not match/);
  });
});

describe('progress', () => {
  it('reports at most about 4 times a second, with the rate, and always the end', () => {
    let now = 0;
    const sent: TransferProgress[] = [];
    const progress = new ProgressReporter<string>((p) => sent.push(p), () => now);
    progress.set('t', 0, 100 * MIB, 'label');
    const piece = 64 * 1024;
    for (let ms = 0; ms < 1000; ms += 10) {
      now += 10;
      progress.add('t', piece);
    }
    assert.ok(sent.length >= 4 && sent.length <= 5, `${sent.length} reports in a second`);
    const last = sent.at(-1)!;
    assert.ok(Math.abs(last.bytesPerSecond - 100 * piece) < piece * 10, `rate ${last.bytesPerSecond}`);
    progress.finish('t');
    assert.equal(sent.at(-1)!.bytesDone, 100 * piece);
    progress.add('t', 1);
    assert.equal(progress.has('t'), false);
  });
});

describe('connection limits', () => {
  it('a device holds at most 8 sockets', () => {
    const limits = new ConnectionLimits();
    for (let i = 0; i < MAX_SOCKETS_PER_DEVICE + 1; i++) assert.equal(limits.admit(`k${i}`, `10.0.0.${i}`, () => {}), true);
    for (let i = 0; i < MAX_SOCKETS_PER_DEVICE; i++) assert.equal(limits.claim(`k${i}`, 'phone'), true);
    assert.equal(limits.claim(`k${MAX_SOCKETS_PER_DEVICE}`, 'phone'), false);
    assert.equal(limits.claim(`k${MAX_SOCKETS_PER_DEVICE}`, 'tablet'), true);
  });

  it('the port holds at most MAX_SOCKETS; strangers make room for newcomers, devices do not', () => {
    const devices = MAX_SOCKETS / MAX_SOCKETS_PER_DEVICE;
    const closed: string[] = [];
    let now = 0;
    const limits = new ConnectionLimits(() => now++);
    for (let i = 0; i < MAX_SOCKETS; i++) {
      assert.equal(limits.admit(`k${i}`, `10.0.${i}.1`, () => closed.push(`k${i}`)), true);
      if (i < MAX_SOCKETS - 1) assert.equal(limits.claim(`k${i}`, `device${i % devices}`), true);
    }
    assert.equal(limits.admit('new1', '10.9.9.9', () => {}), true, 'the one stranger makes room');
    assert.deepEqual(closed, [`k${MAX_SOCKETS - 1}`]);
    assert.equal(limits.claim('new1', `device${devices - 1}`), true);
    assert.equal(limits.admit('new2', '10.9.9.8', () => {}), false, 'every socket belongs to a device');
    assert.equal(limits.size, MAX_SOCKETS);
  });

  it('one address holds at most 8 unproven sockets; the oldest goes', () => {
    const closed: string[] = [];
    let now = 0;
    const limits = new ConnectionLimits(() => now++);
    for (let i = 0; i <= MAX_UNPROVEN_PER_ADDRESS; i++) limits.admit(`k${i}`, '10.0.0.1', () => closed.push(`k${i}`));
    assert.deepEqual(closed, ['k0']);
    assert.equal(limits.size, MAX_UNPROVEN_PER_ADDRESS);
  });

  it('a full port closes a socket of the address holding the most unproven ones, not the newcomer\'s', () => {
    const closed: string[] = [];
    let now = 0;
    const limits = new ConnectionLimits(() => now++);
    // The phone's address holds 1 unproven socket, and is the oldest of all.
    limits.admit('phone', '10.0.0.20', () => closed.push('phone'));
    let filled = 1;
    for (let address = 0; filled < MAX_SOCKETS; address++) {
      for (let i = 0; i < MAX_UNPROVEN_PER_ADDRESS && filled < MAX_SOCKETS; i++, filled++) {
        limits.admit(`a${address}-${i}`, `10.1.${address}.1`, () => closed.push(`a${address}-${i}`));
      }
    }
    assert.equal(limits.admit('phone2', '10.0.0.20', () => {}), true);
    assert.equal(closed.length, 1);
    assert.match(closed[0]!, /^a0-0$/, 'the oldest socket of the first full address goes');
  });

  it('unpairing closes the device\'s sockets', () => {
    const closed: string[] = [];
    const limits = new ConnectionLimits();
    limits.admit('a', '10.0.0.1', () => closed.push('a'));
    limits.admit('b', '10.0.0.1', () => closed.push('b'));
    limits.claim('a', 'phone');
    limits.closeDevice('phone');
    assert.deepEqual(closed, ['a']);
    assert.equal(limits.size, 1);
  });
});

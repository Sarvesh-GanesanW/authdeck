/**
 * Checks that held up in the review (these pass): token guessing and reuse, cross-transfer and
 * cross-device tokens, Range and chunk-index abuse, names that try to leave the receive folder,
 * and a link planted at the final name.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import https from 'node:https';
import { candidateName } from '../../src/transfer/names';
import { plantFileLink } from '../helpers/disk';
import { REVIEW_PORTS, request, scratchDir, startRig, type Rig } from './harness';

const MIB = 1024 * 1024;
const PORT = REVIEW_PORTS.finishRace;
let rig: Rig | null = null;
after(async () => rig?.stop());

const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
type Ticket = { transferId: string; token: string; name: string };

function rangeGet(urlPath: string, token: string, range: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port: PORT, path: urlPath, rejectUnauthorized: false, agent: false, headers: { authorization: `Bearer ${token}`, range } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('sound', () => {
  it('refuses strangers, reused and crossed tokens, bad ranges and indexes; keeps names inside; never follows a link at the final name', async () => {
    rig = await startRig(PORT);
    const a = (await rig.files.handleLink('phone', 'file.offer', { name: '../../.ssh/authorized_keys', size: MIB, chunkSize: MIB })) as Ticket;
    const b = (await rig.files.handleLink('tablet', 'file.offer', { name: 'CON', size: MIB, chunkSize: MIB })) as Ticket;
    assert.equal(a.name, '_.._.ssh_authorized_keys');
    assert.equal(b.name, '_CON');
    const url = (t: Ticket, s = '') => `/ft/v1/transfers/${t.transferId}${s}`;

    assert.equal((await request(PORT, 'GET', url(a), null)).status, 401);
    assert.equal((await request(PORT, 'GET', url(a), `ft1_${crypto.randomBytes(32).toString('base64url')}`)).status, 401);
    assert.equal((await request(PORT, 'GET', url(a), b.token)).body.error, 'token_wrong_transfer');
    assert.equal((await request(PORT, 'PUT', url(a, '/chunks/1'), a.token, Buffer.alloc(1))).body.error, 'chunk_out_of_range');
    assert.equal((await request(PORT, 'PUT', url(a, '/chunks/0'), a.token, Buffer.alloc(10))).body.error, 'wrong_length');
    assert.equal(await rangeGet(url(a, '/data'), a.token, 'bytes=0-1'), 405);

    // A link planted at the final name is left alone; the upload takes "name (1)".
    const outside = path.join(scratchDir('outside'), 'target');
    fs.writeFileSync(outside, 'keep');
    fs.mkdirSync(rig.receiveDir, { recursive: true });
    plantFileLink(outside, path.join(rig.receiveDir, a.name));
    const bytes = crypto.randomBytes(MIB);
    assert.equal((await request(PORT, 'PUT', url(a, '/chunks/0'), a.token, bytes)).status, 200);
    const finish = await request(PORT, 'POST', url(a, '/finish'), a.token, Buffer.from(JSON.stringify({ sha256: [sha(bytes)] })));
    assert.equal(finish.body.savedAs, candidateName(a.name, 1));
    assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
    assert.equal((await request(PORT, 'GET', url(a), a.token)).body.error, 'token_used');

    // Ranges on a computer-offered download: only whole chunks.
    const src = path.join(scratchDir('src'), 'notes.txt');
    fs.writeFileSync(src, crypto.randomBytes(3 * MIB));
    const offered = await rig.files.offerToDevice('phone', src);
    await assert.rejects(rig.files.handleLink('tablet', 'file.pull', { offerId: offered.offerId }));
    const pull = (await rig.files.handleLink('phone', 'file.pull', { offerId: offered.offerId, chunkSize: MIB })) as Ticket;
    for (const range of ['bytes=0-2', `bytes=1-${MIB}`, `bytes=${3 * MIB}-${4 * MIB - 1}`, 'bytes=0-1048575,0-1', 'bytes=-1']) {
      assert.equal(await rangeGet(url(pull, '/data'), pull.token, range), 416, range);
    }
    assert.equal(await rangeGet(url(pull, '/data'), pull.token, `bytes=${MIB}-${2 * MIB - 1}`), 206);
  });
});

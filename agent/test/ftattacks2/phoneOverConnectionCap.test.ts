/**
 * PoC (review 2, reliability): the phone opens more connections than the agent lets one device
 * hold, so its own transfers starve each other.
 *
 * The agent allows MAX_SOCKETS_PER_DEVICE (8) claimed connections per device (connections.ts) and
 * answers the ninth with 503 too_many_connections and a close. The phone runs every transfer on
 * its own HTTP client with TRANSFER_CONNECTIONS (4) workers (controller.ts; Android pinnedClient per
 * transfer in TransferManager.kt:189, iOS one URLSession per transfer with
 * httpMaximumConnectionsPerHost = connections, AgentSession.swift:200), and lets
 * MAX_RUNNING_DOWNLOADS (3) downloads run at once, with uploads not capped at all. Keep-alive keeps
 * the first transfers' sockets claimed between chunks, so a third transfer's workers get 503 on
 * every try. A 503 is retried 10 times over about 24 s (RetryPolicy.kt / RetryPolicy.swift), then
 * that worker fails the whole transfer with too_many_retries.
 *
 * Here: two transfers' four keep-alive connections each stay open between chunks (as the phone's
 * do mid-transfer), then a third transfer sends its four chunks.
 *
 * Fixed: the phone now runs at most MAX_RUNNING_TRANSFERS (3) transfers at once, uploads and
 * downloads together, and the agent allows 16 per device. The phone's numbers are read from
 * app/src/transfer/controller.ts as text: importing the app module would pull its React Native
 * types into the agent's type check.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MAX_SOCKETS_PER_DEVICE } from '../../src/transfer/connections';
import { REVIEW2_PORTS, request, startRig, type Rig } from './harness';

const MIB = 1024 * 1024;
const CONTROLLER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../app/src/transfer/controller.ts');

/** A numeric `export const` of the phone's transfer controller. */
function phoneConstant(name: string): number {
  const match = new RegExp(`export const ${name} = (\\d+);`).exec(fs.readFileSync(CONTROLLER, 'utf8'));
  assert.ok(match, `${name} is no longer a number in app/src/transfer/controller.ts; update this test`);
  return Number(match[1]);
}

const MAX_RUNNING_TRANSFERS = phoneConstant('MAX_RUNNING_TRANSFERS');
const TRANSFER_CONNECTIONS = phoneConstant('TRANSFER_CONNECTIONS');

let rig: Rig | null = null;
const agents: https.Agent[] = [];
after(async () => {
  for (const agent of agents) agent.destroy();
  await rig?.stop();
});

/** Offers an upload of `chunks` chunks and sends them all at once over one keep-alive pool, as one phone transfer does. */
async function runTransfer(files: Rig['files'], label: string, chunks: number): Promise<number[]> {
  const ticket = (await files.handleLink('phone', 'file.offer', { name: `${label}.jpg`, size: chunks * MIB, chunkSize: MIB })) as { transferId: string; token: string };
  const agent = new https.Agent({ keepAlive: true, maxSockets: chunks, rejectUnauthorized: false });
  agents.push(agent);
  const replies = await Promise.all(
    Array.from({ length: chunks }, (_, i) => request(REVIEW2_PORTS.sockets, 'PUT', `/ft/v1/transfers/${ticket.transferId}/chunks/${i}`, ticket.token, crypto.randomBytes(MIB), agent)),
  );
  return replies.map((r) => r.status);
}

describe('one phone running the transfers it allows itself', () => {
  it('gets no 503 too_many_connections (fails while 3 x 4 connections exceed the 8 per device)', async () => {
    console.log(`phone: ${MAX_RUNNING_TRANSFERS} transfers x ${TRANSFER_CONNECTIONS} connections = ${MAX_RUNNING_TRANSFERS * TRANSFER_CONNECTIONS}; agent allows ${MAX_SOCKETS_PER_DEVICE} per device`);
    assert.ok(MAX_RUNNING_TRANSFERS * TRANSFER_CONNECTIONS <= MAX_SOCKETS_PER_DEVICE, "the phone's own cap exceeds what the agent allows one device");
    rig = await startRig(REVIEW2_PORTS.sockets);
    const statuses: number[][] = [];
    for (let t = 0; t < MAX_RUNNING_TRANSFERS; t++) statuses.push(await runTransfer(rig.files, `photo${t}`, TRANSFER_CONNECTIONS));
    console.log(`chunk replies per transfer: ${JSON.stringify(statuses)}`);
    assert.ok(statuses.flat().every((status) => status === 200), 'the phone was refused connections it opened for its own transfers');
  });

  it(`refuses connection ${MAX_SOCKETS_PER_DEVICE + 1} with a 503 that names the limit`, async () => {
    // The first case left 12 keep-alive connections claimed; fill up to the limit, then one more.
    assert.ok(rig, 'the first case started the agent');
    const held = MAX_RUNNING_TRANSFERS * TRANSFER_CONNECTIONS;
    assert.deepEqual(await runTransfer(rig.files, 'fill', MAX_SOCKETS_PER_DEVICE - held), new Array(MAX_SOCKETS_PER_DEVICE - held).fill(200));
    const ticket = (await rig.files.handleLink('phone', 'file.offer', { name: 'one-more.jpg', size: MIB, chunkSize: MIB })) as { transferId: string; token: string };
    const extra = await request(REVIEW2_PORTS.sockets, 'GET', `/ft/v1/transfers/${ticket.transferId}`, ticket.token);
    console.log(`connection ${MAX_SOCKETS_PER_DEVICE + 1}: ${extra.status} ${JSON.stringify(extra.body)}`);
    assert.equal(extra.status, 503);
    assert.equal(extra.body.error, 'too_many_connections');
    assert.match(String(extra.body.message), new RegExp(`over its limit of ${MAX_SOCKETS_PER_DEVICE} connections`));
  });
});

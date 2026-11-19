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
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import https from 'node:https';
import { after, describe, it } from 'node:test';
import { MAX_RUNNING_DOWNLOADS, TRANSFER_CONNECTIONS } from '../../../app/src/transfer/controller';
import { MAX_SOCKETS_PER_DEVICE } from '../../src/transfer/connections';
import { REVIEW2_PORTS, request, startRig, type Rig } from './harness';

const MIB = 1024 * 1024;
let rig: Rig | null = null;
const agents: https.Agent[] = [];
after(async () => {
  for (const agent of agents) agent.destroy();
  await rig?.stop();
});

describe('one phone running the transfers it allows itself', () => {
  it('gets no 503 too_many_connections (fails while 3 x 4 connections exceed the 8 per device)', async () => {
    console.log(`phone: ${MAX_RUNNING_DOWNLOADS} downloads x ${TRANSFER_CONNECTIONS} connections = ${MAX_RUNNING_DOWNLOADS * TRANSFER_CONNECTIONS}; agent allows ${MAX_SOCKETS_PER_DEVICE} per device`);
    rig = await startRig(REVIEW2_PORTS.sockets);
    const statuses: number[][] = [];
    for (let t = 0; t < MAX_RUNNING_DOWNLOADS; t++) {
      const ticket = (await rig.files.handleLink('phone', 'file.offer', { name: `photo${t}.jpg`, size: TRANSFER_CONNECTIONS * MIB, chunkSize: MIB })) as { transferId: string; token: string };
      const agent = new https.Agent({ keepAlive: true, maxSockets: TRANSFER_CONNECTIONS, rejectUnauthorized: false });
      agents.push(agent);
      const replies = await Promise.all(
        Array.from({ length: TRANSFER_CONNECTIONS }, (_, i) =>
          request(REVIEW2_PORTS.sockets, 'PUT', `/ft/v1/transfers/${ticket.transferId}/chunks/${i}`, ticket.token, crypto.randomBytes(MIB), agent),
        ),
      );
      statuses.push(replies.map((r) => r.status));
    }
    console.log(`chunk replies per transfer: ${JSON.stringify(statuses)}`);
    assert.ok(statuses.flat().every((status) => status === 200), 'the phone was refused connections it opened for its own transfers');
  });
});

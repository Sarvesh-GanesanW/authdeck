/**
 * The transfer controller over the app's real link client, against the real agent and its file
 * transfer service: the file.* calls, the reply checks and the file.offered event, end to end.
 * The native module is the fake; it records what the controller hands it.
 */
import { Platform } from '../native';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { type AgentSession, onFileEvent, openSession, pairWithQr } from '../../src/net/client';
import type { FileMethod, FileMethods } from '../../src/protocol';
import { TransferController, EMPTY_SAVED, type SavedTransfers, type TransferNotice } from '../../src/transfer/controller';
import { newLinkKey } from '../linkServers';
import { FakeTransferModule } from './fakeNative';
import { type FileAgent, startFileAgent } from './agentWithFiles';

const LOOPBACK = '127.0.0.1';

let agent: FileAgent;
let session: AgentSession;

before(async () => {
  Platform.OS = 'ios';
  agent = await startFileAgent();
  const device = newLinkKey();
  await pairWithQr([LOOPBACK], agent.port, agent.linkKey, agent.pairSecret(), device, { deviceId: 'phone', deviceName: 'Phone' });
  ({ session } = await openSession(LOOPBACK, agent.port, device, agent.linkKey));
});
after(async () => {
  session?.close();
  await agent?.close();
});

function controllerOverSession() {
  const native = new FakeTransferModule();
  const notices: TransferNotice[] = [];
  let saved: SavedTransfers = EMPTY_SAVED;
  const controller = new TransferController({
    native,
    link: { request: <M extends FileMethod>(method: M, params: FileMethods[M]['params']) => session.request(method, params) as Promise<FileMethods[M]['result']> },
    computer: () => ({ agentId: 'agent', name: 'Mac', host: LOOPBACK }),
    chosenComputer: () => ({ agentId: 'agent', name: 'Mac' }),
    computerName: () => 'Mac',
    storage: { load: async () => saved, save: async (next) => void (saved = next) },
    beforeTransfer: async () => undefined,
    say: (notice) => notices.push(notice),
  });
  return { controller, native, notices };
}

describe('file transfer against the real agent', () => {
  it('offers a file and starts the upload with the agent’s own port and certificate pin', async () => {
    const { controller, native } = controllerOverSession();
    await controller.start();
    await controller.send([{ uri: 'content://media/7', name: '../holiday.mov', size: 5_000_000 }]);
    const [call] = native.callsOf('startUpload');
    assert.ok(call, 'no upload started');
    assert.equal(call.start.port, agent.files.endpoint.port);
    assert.equal(call.start.spkiSha256, agent.files.endpoint.spkiSha256);
    assert.match(call.start.spkiSha256, /^[0-9a-f]{64}$/);
    assert.equal(call.start.host, LOOPBACK);
    assert.equal(call.start.connections, 4);
    assert.match(call.start.transferId, /^[0-9a-f]{32}$/);
    // The agent's sanitized name, not the one offered.
    assert.equal(call.start.name, '_holiday.mov');
    assert.ok(call.start.chunkSize > 0);
    controller.stop();
  });

  it('turns the agent’s no-room answer into words with the sizes, and starts nothing', async () => {
    const { controller, native, notices } = controllerOverSession();
    agent.setFreeBytes(1_000_000);
    try {
      await controller.start();
      await controller.send([{ uri: 'u', name: 'big.iso', size: 2_000_000_000 }]);
    } finally {
      agent.setFreeBytes(null);
    }
    assert.equal(native.callsOf('startUpload').length, 0);
    assert.equal(notices.length, 1);
    assert.match(notices[0]!.title, /Mac doesn't have room for big.iso/);
    assert.match(notices[0]!.detail!, /It needs 2\.\d GB free and has \d/);
    controller.stop();
  });

  it('gets a fresh token for its transfer when native asks', async () => {
    const { controller, native } = controllerOverSession();
    await controller.start();
    await controller.send([{ uri: 'u', name: 'notes.txt', size: 10 }]);
    const { transferId, token } = native.callsOf('startUpload')[0]!.start;
    native.emit('onNeedsToken', { transferId });
    for (let i = 0; i < 50 && native.callsOf('provideToken').length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    const [provided] = native.callsOf('provideToken');
    assert.equal(provided?.transferId, transferId);
    assert.match(provided!.token!, /^ft1_/);
    assert.notEqual(provided!.token, token);
    controller.stop();
  });

  it('receives the computer’s offer as an event, then pulls it on Save', async () => {
    const { controller, native } = controllerOverSession();
    await controller.start();
    const off = onFileEvent((message) => void controller.offered(message.data));
    const file = path.join(agent.outbox, 'report.pdf');
    fs.writeFileSync(file, 'x'.repeat(1234));
    const offer = await agent.files.offerToDevice('phone', file);
    for (let i = 0; i < 50 && controller.view().incoming.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    off();
    assert.deepEqual(controller.view().incoming, [{ offerId: offer.offerId, name: 'report.pdf', size: 1234, agentId: 'agent', computerName: 'Mac' }]);

    await controller.save(offer.offerId);
    const [download] = native.callsOf('startDownload');
    assert.equal(download?.start.name, 'report.pdf');
    assert.equal(download?.start.size, 1234);
    assert.equal(download?.start.spkiSha256, agent.files.endpoint.spkiSha256);
    controller.stop();
  });

  it('declines an offer; the agent then refuses to pull it', async () => {
    const { controller } = controllerOverSession();
    await controller.start();
    const file = path.join(agent.outbox, 'nope.bin');
    fs.writeFileSync(file, 'y');
    const offer = await agent.files.offerToDevice('phone', file);
    await controller.offered(offer);
    await controller.decline(offer.offerId);
    await assert.rejects(session.request('file.pull', { offerId: offer.offerId }), (err: { code?: string }) => err.code === 'not_found');
    controller.stop();
  });
});

/** File transfer wired into the real agent (startAgent) on a temp home: settings, the feature flag, offerToDevice, unpairing. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { startAgent } from '../../src/agent';
import { loadConfig, loadLinkKey, receiveDirFor, updateConfig } from '../../src/config';
import type { AgentEvent } from '../../src/events';
import { DEFAULT_TRANSFER_PORT, FILE_TRANSFER_FEATURE } from '../../src/protocol';
import { CERT_FILE } from '../../src/transfer/cert';
import { pairByQr, newDeviceKey } from '../helpers/link';
import { TEST_PORTS, tempDir } from './helpers';

const saved = process.env.AUTHDECK_HOME;
afterEach(() => {
  if (saved === undefined) delete process.env.AUTHDECK_HOME;
  else process.env.AUTHDECK_HOME = saved;
});

/** A temp home whose agent.json sends received files to a temp folder. */
function homeWithReceiveDir(): { home: string; receiveDir: string } {
  const home = tempDir();
  const receiveDir = path.join(tempDir(), 'Received');
  loadConfig(home);
  updateConfig(home, (config) => (config.receiveDir = receiveDir));
  process.env.AUTHDECK_HOME = home;
  return { home, receiveDir };
}

/** Waits for something the agent finishes in the background (a cancel deletes files after it answers). */
async function until(isDone: () => boolean): Promise<void> {
  for (let tries = 0; tries < 100 && !isDone(); tries++) await new Promise((resolve) => setTimeout(resolve, 20));
}

async function hello(port: number): Promise<{ features?: string[] }> {
  return (await fetch(`http://127.0.0.1:${port}/authdeck/hello`)).json() as Promise<{ features?: string[] }>;
}

function put(home: string, urlPath: string, token: string, body: Buffer, method = 'PUT'): Promise<any> {
  return new Promise((resolve, reject) => {
    const request = https.request(
      { host: '127.0.0.1', port: TEST_PORTS.agentTransfer, method, path: urlPath, ca: fs.readFileSync(path.join(home, CERT_FILE)), checkServerIdentity: () => undefined, agent: false, headers: { authorization: `Bearer ${token}`, 'content-length': body.length } },
      (response) => {
        let text = '';
        response.on('data', (data) => (text += data));
        response.on('end', () => resolve({ status: response.statusCode, ...JSON.parse(text) }));
      },
    );
    request.on('error', reject);
    request.end(body);
  });
}

describe('settings', () => {
  it('agent.json has the transfer port next to the main port, and received files go to ~/Downloads/AuthDeck unless set', () => {
    const home = tempDir();
    const config = loadConfig(home);
    assert.equal(config.transferPort, DEFAULT_TRANSFER_PORT);
    assert.equal(DEFAULT_TRANSFER_PORT, 47475);
    assert.equal(receiveDirFor({}, '/Users/ada'), path.join('/Users/ada', 'Downloads', 'AuthDeck'));
    assert.equal(receiveDirFor({ receiveDir: 'Desktop/In' }, '/Users/ada'), path.resolve('/Users/ada', 'Desktop', 'In'));
  });
});

describe('file transfer in startAgent', () => {
  it('lists the feature, takes a file from a paired phone, offers one back, and unpairing ends its transfers', async () => {
    const { home, receiveDir } = homeWithReceiveDir();
    const events: AgentEvent[] = [];
    const agent = await startAgent({ port: TEST_PORTS.agentLink, transferPort: TEST_PORTS.agentTransfer, dryRun: true, onEvent: (event) => events.push(event) }, () => {});
    try {
      assert.equal(agent.transferPort, TEST_PORTS.agentTransfer);
      assert.ok((await hello(agent.port)).features?.includes(FILE_TRANSFER_FEATURE));
      const window = agent.openPairing();
      const phone = await pairByQr(agent.port, loadLinkKey(home).public, window.pairSecret, newDeviceKey(), { deviceId: 'phone', deviceName: 'Phone' });
      assert.equal(fs.existsSync(receiveDir), false, 'made on first use');
      const content = crypto.randomBytes(1000);
      const offer = (await phone.request('file.offer', { name: 'note.txt', size: content.length, chunkSize: 1024 * 1024 })).result;
      const chunk = await put(home, `/ft/v1/transfers/${offer.transferId}/chunks/0`, offer.token, content);
      const finish = await put(home, `/ft/v1/transfers/${offer.transferId}/finish`, offer.token, Buffer.from(JSON.stringify({ sha256: [chunk.sha256] })), 'POST');
      assert.deepEqual(finish, { status: 200, savedAs: 'note.txt', size: 1000 });
      assert.deepEqual(fs.readFileSync(path.join(receiveDir, 'note.txt')), content);
      if (process.platform === 'darwin') {
        const { execFileSync } = await import('node:child_process');
        assert.match(execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', path.join(receiveDir, 'note.txt')]).toString(), /^0081;[0-9a-f]+;AuthDeck Agent;/);
      }
      assert.ok(events.some((e) => e.type === 'transfer.ended' && e.outcome === 'done' && e.savedPath === path.join(receiveDir, 'note.txt') && e.receiveDir === receiveDir));

      const source = path.join(tempDir(), 'photo.jpg');
      fs.writeFileSync(source, 'jpeg');
      const offered = await agent.offerToDevice('phone', source);
      assert.equal((await phone.event('file.offered')).data.offerId, offered.offerId);
      const open = (await phone.request('file.offer', { name: 'big.bin', size: 5 * 1024 * 1024 })).result;
      assert.equal(agent.revokeDevice('phone'), true);
      await until(() => events.some((e) => e.type === 'transfer.ended' && e.transferId === open.transferId && e.outcome === 'cancelled'));
      assert.deepEqual(fs.readdirSync(path.join(receiveDir, '.authdeck-partial')), []);
      assert.deepEqual(fs.readdirSync(path.join(home, 'transfers')), []);
      assert.ok(events.some((e) => e.type === 'transfer.ended' && e.transferId === open.transferId && e.outcome === 'cancelled'));
      await assert.rejects(agent.offerToDevice('phone', source), /not paired/);
    } finally {
      await agent.stop();
    }
  });

  it('runs without file transfer, and says why, when the transfer port is taken', async () => {
    homeWithReceiveDir();
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(TEST_PORTS.agentTransfer, '0.0.0.0', resolve));
    const lines: string[] = [];
    try {
      const agent = await startAgent({ port: TEST_PORTS.agentLink, transferPort: TEST_PORTS.agentTransfer, dryRun: true }, (line) => lines.push(line));
      try {
        assert.equal(agent.transferPort, null);
        assert.equal((await hello(agent.port)).features?.includes(FILE_TRANSFER_FEATURE) ?? false, false);
        assert.ok(lines.some((line) => line.startsWith('File transfer is off:') && line.includes(String(TEST_PORTS.agentTransfer))));
        await assert.rejects(agent.offerToDevice('phone', os.tmpdir()), /File transfer is off/);
      } finally {
        await agent.stop();
      }
    } finally {
      blocker.close();
    }
  });

  it('an agent on any free port takes any free transfer port too, never 47475', async () => {
    homeWithReceiveDir();
    const agent = await startAgent({ port: 0, dryRun: true }, () => {});
    try {
      assert.notEqual(agent.transferPort, DEFAULT_TRANSFER_PORT);
      assert.ok(agent.transferPort! > 0);
    } finally {
      await agent.stop();
    }
  });

  it('external unpairing in agent.json ends transfers and emits device.revoked even without an active WebSocket', async () => {
    const { home, receiveDir } = homeWithReceiveDir();
    const events: AgentEvent[] = [];
    const agent = await startAgent({ port: TEST_PORTS.agentLink, transferPort: TEST_PORTS.agentTransfer, dryRun: true, onEvent: (event) => events.push(event) }, () => {});
    try {
      const window1 = agent.openPairing();
      const offlinePhone = await pairByQr(agent.port, loadLinkKey(home).public, window1.pairSecret, newDeviceKey(), { deviceId: 'offline-phone', deviceName: 'Offline Phone' });
      const window2 = agent.openPairing();
      const onlinePhone = await pairByQr(agent.port, loadLinkKey(home).public, window2.pairSecret, newDeviceKey(), { deviceId: 'online-phone', deviceName: 'Online Phone' });

      const openUpload = (await offlinePhone.request('file.offer', { name: 'pending.bin', size: 2 * 1024 * 1024 })).result;
      const source = path.join(tempDir(), 'offer.txt');
      fs.writeFileSync(source, 'offer-bytes');
      const openOffer = await agent.offerToDevice('offline-phone', source);

      // Disconnect offline-phone so it has NO active WebSocket when agent.json is updated externally.
      offlinePhone.close();
      await offlinePhone.closed;
      await until(() => !agent.connectedDeviceIds().has('offline-phone'));

      // External unpair (e.g. `authdeck-agent devices --revoke-all`).
      updateConfig(home, (config) => {
        config.devices = [];
      });

      await until(
        () =>
          events.some((e) => e.type === 'device.revoked' && e.deviceId === 'offline-phone') &&
          events.some((e) => e.type === 'device.revoked' && e.deviceId === 'online-phone') &&
          events.some((e) => e.type === 'transfer.ended' && e.transferId === openUpload.transferId),
      );
      await onlinePhone.closed;

      assert.deepEqual(fs.readdirSync(path.join(home, 'transfers')), []);
      assert.deepEqual(fs.readdirSync(path.join(receiveDir, '.authdeck-partial')), []);
      assert.ok(events.some((e) => e.type === 'transfer.ended' && e.transferId === openUpload.transferId && e.outcome === 'cancelled'));
      assert.ok(events.some((e) => e.type === 'transfer.offerEnded' && e.offerId === openOffer.offerId && e.outcome === 'cancelled'));
      assert.equal(events.filter((e) => e.type === 'device.revoked' && e.deviceId === 'offline-phone').length, 1);
      assert.equal(events.filter((e) => e.type === 'device.revoked' && e.deviceId === 'online-phone').length, 1);
    } finally {
      await agent.stop();
    }
  });

  it('external re-keying in agent.json revokes the old pairing even without an active WebSocket', async () => {
    const { home, receiveDir } = homeWithReceiveDir();
    const events: AgentEvent[] = [];
    const agent = await startAgent({ port: TEST_PORTS.agentLink, transferPort: TEST_PORTS.agentTransfer, dryRun: true, onEvent: (event) => events.push(event) }, () => {});
    try {
      const window = agent.openPairing();
      const phone = await pairByQr(agent.port, loadLinkKey(home).public, window.pairSecret, newDeviceKey(), { deviceId: 'rekeyed', deviceName: 'Phone' });
      const openUpload = (await phone.request('file.offer', { name: 'old.bin', size: 1024 * 1024 })).result;
      phone.close();
      await phone.closed;
      await until(() => !agent.connectedDeviceIds().has('rekeyed'));

      updateConfig(home, (config) => {
        const entry = config.devices.find((d) => d.deviceId === 'rekeyed');
        if (entry) entry.linkKey = Buffer.from(crypto.randomBytes(32)).toString('base64url');
      });

      await until(
        () =>
          events.some((e) => e.type === 'device.revoked' && e.deviceId === 'rekeyed') &&
          events.some((e) => e.type === 'transfer.ended' && e.transferId === openUpload.transferId),
      );
      assert.deepEqual(fs.readdirSync(path.join(home, 'transfers')), []);
      assert.deepEqual(fs.readdirSync(path.join(receiveDir, '.authdeck-partial')), []);
      assert.ok(events.some((e) => e.type === 'transfer.ended' && e.transferId === openUpload.transferId && e.outcome === 'cancelled'));
    } finally {
      await agent.stop();
    }
  });
});

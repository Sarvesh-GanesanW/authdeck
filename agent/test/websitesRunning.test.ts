/** The website side of a whole running agent: what it announces, what a restart keeps, and unpairing from the command line. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, it } from 'node:test';
import { startAgent } from '../src/agent';
import { loadConfig, loadLinkKey, updateConfig } from '../src/config';
import { DECK_FEATURE, ENV_FEATURE, FILE_TRANSFER_FEATURE, PROTOCOL_VERSION, SITE_KEYS_FEATURE, WORK_FEATURE } from '../src/protocol';
import { CHROME, SITE, tempDir } from './helpers/websites';
import { connectDevice, newDeviceKey, pairByPin, pairByQr } from './helpers/link';
import { testSocketPath } from './helpers/socket';

const home = tempDir('running');
const saved = process.env.AUTHDECK_HOME;
after(() => {
  if (saved === undefined) delete process.env.AUTHDECK_HOME;
  else process.env.AUTHDECK_HOME = saved;
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

it('what a website answers can not drive the terminal the log is shown in', async () => {
  const own = tempDir('running-log');
  process.env.AUTHDECK_HOME = own;
  const lines: string[] = [];
  const realFetch = globalThis.fetch;
  const agent = await startAgent({ port: 0, transferPort: 0, envSocket: testSocketPath(own), dryRun: true }, (line) => lines.push(line));
  try {
    assert.ok(lines.some((line) => line.includes('\n')), 'the first lines, for a person, keep their form');
    agent.websites.add(SITE);
    const ws = { origin: SITE, headers: { 'user-agent': CHROME } };
    const key = newDeviceKey();
    (await pairByPin(agent.port, agent.websites.showPin(SITE).pin, key, { deviceId: 'web', deviceName: 'x' }, { ws })).raw.close();
    const session = await connectDevice(agent.port, key, loadLinkKey(own).public, { ws });
    await session.request('deck.offer', { name: 'Groundwork', path: '/do', token: 'made-up-token-1234', keys: [{ id: 'new', label: 'New item' }] });
    const phone = await pairByQr(agent.port, loadLinkKey(own).public, agent.openPairing().pairSecret, newDeviceKey(), { deviceId: 'phone', deviceName: 'Phone' });
    const { apps } = (await phone.request('apps.list', {})).result;
    const evil = '\u001b[2J\u001b]0;evil\u0007\n[12:00:00] paired Somebody';
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => (String(url).startsWith(SITE) ? new Response(evil) : realFetch(url, init))) as typeof fetch;
    const from = lines.length;
    assert.equal((await phone.request('run', { action: { type: 'launch', appId: apps[0].id, appName: 'x' } })).ok, false);
    const written = lines.slice(from).filter((line) => line.includes('did not answer to a key'));
    assert.equal(written.length, 1);
    assert.doesNotMatch(written[0]!, /[\p{Cc}\p{Cf}]/u);
    phone.close();
    session.close();
  } finally {
    globalThis.fetch = realFetch;
    await agent.stop();
    fs.rmSync(own, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

it('a website stays on the list over a restart, and "devices --revoke-all" puts its browser out', async () => {
  process.env.AUTHDECK_HOME = home;
  const ws = { origin: SITE, headers: { 'user-agent': CHROME } };
  const start = () => startAgent({ port: 0, transferPort: 0, envSocket: testSocketPath(home), dryRun: true }, () => {});
  const key = newDeviceKey();
  let agent = await start();
  try {
    const hello = (await (await fetch(`http://127.0.0.1:${agent.port}/authdeck/hello`)).json()) as { features: string[]; protocol: number };
    assert.deepEqual(hello.features, [ENV_FEATURE, DECK_FEATURE, WORK_FEATURE, SITE_KEYS_FEATURE, FILE_TRANSFER_FEATURE]);
    assert.equal(hello.protocol, PROTOCOL_VERSION);
    assert.deepEqual(agent.websites.view().websites, [], 'the list starts empty');
    await assert.rejects(connectDevice(agent.port, key, loadLinkKey(home).public, { ws }), 'nobody is allowed yet');

    agent.websites.add(SITE);
    const { pin } = agent.websites.showPin(SITE);
    (await pairByPin(agent.port, pin, key, { deviceId: 'web', deviceName: 'x' }, { ws })).raw.close();
    assert.equal(agent.pairingWindow(), null, 'the PIN is gone once it was used');
    assert.deepEqual(loadConfig(home).devices, [], 'an agent without this feature would find no device here');
  } finally {
    await agent.stop();
  }

  agent = await start();
  try {
    assert.deepEqual(agent.websites.view().websites.map((w) => [w.origin, w.browsers.length]), [[SITE, 1]]);
    const session = await connectDevice(agent.port, key, loadLinkKey(home).public, { ws });
    assert.deepEqual((await session.request('deck.list', {})).result, { pages: [] });
    // The two lists `devices --revoke-all` clears, written by another process.
    updateConfig(home, (config) => {
      config.devices = [];
      config.websiteDevices = [];
    });
    await session.closed;
    await assert.rejects(connectDevice(agent.port, key, loadLinkKey(home).public, { ws }));
    assert.deepEqual(agent.websites.view().websites.map((w) => [w.origin, w.browsers.length]), [[SITE, 0]]);
  } finally {
    await agent.stop();
  }
  assert.ok(fs.existsSync(path.join(home, 'agent.json')));
});

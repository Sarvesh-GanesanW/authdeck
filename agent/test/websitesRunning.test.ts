/** The website side of a whole running agent: what it announces, what a restart keeps, and unpairing from the command line. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, it } from 'node:test';
import { startAgent } from '../src/agent';
import { loadConfig, loadLinkKey, updateConfig } from '../src/config';
import { DECK_FEATURE, ENV_FEATURE, FILE_TRANSFER_FEATURE, PROTOCOL_VERSION, SITE_KEYS_FEATURE, WORK_FEATURE } from '../src/protocol';
import { CHROME, SITE, tempDir } from './helpers/websites';
import { connectDevice, newDeviceKey, pairByPin } from './helpers/link';
import { testSocketPath } from './helpers/socket';

const home = tempDir('running');
const saved = process.env.AUTHDECK_HOME;
after(() => {
  if (saved === undefined) delete process.env.AUTHDECK_HOME;
  else process.env.AUTHDECK_HOME = saved;
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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

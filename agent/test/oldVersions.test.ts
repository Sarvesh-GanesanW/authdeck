/** Apps of 0.4.3 and 0.5.0 at a whole running agent, with a website allowed there and its keys offered. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, it } from 'node:test';
import { startAgent } from '../src/agent';
import { loadConfig, loadLinkKey } from '../src/config';
import { ENV_FEATURE, FILE_TRANSFER_FEATURE, PROTOCOL_VERSION } from '../src/protocol';
import { connectDevice, newDeviceKey, pairByPin, pairByQr } from './helpers/link';
import { askAsOldApp, checkOldEvents, OLD_VERSIONS } from './helpers/oldApps';
import { testSocketPath } from './helpers/socket';
import { CHROME, SITE, tempDir } from './helpers/websites';

const temps: string[] = [];
const temp = (name: string) => (temps.push(tempDir(name)), temps.at(-1)!);
const saved = process.env.AUTHDECK_HOME;
after(() => {
  if (saved === undefined) delete process.env.AUTHDECK_HOME;
  else process.env.AUTHDECK_HOME = saved;
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

for (const version of OLD_VERSIONS) {
  it(`an app of ${version} pairs by QR code and by PIN, and everything it asks for works`, async () => {
    const home = temp(`old-${version}`);
    process.env.AUTHDECK_HOME = home;
    const agent = await startAgent({ port: 0, transferPort: 0, envSocket: testSocketPath(home), dryRun: true }, () => {});
    try {
      const linkKey = loadLinkKey(home).public;
      const ws = { origin: SITE, headers: { 'user-agent': CHROME } };
      const browserKey = newDeviceKey();
      agent.websites.add(SITE);
      (await pairByPin(agent.port, agent.websites.showPin(SITE).pin, browserKey, { deviceId: 'web', deviceName: 'x' }, { ws })).raw.close();
      const website = await connectDevice(agent.port, browserKey, linkKey, { ws });
      const offer = await website.request('deck.offer', { name: 'Groundwork', path: '/api/keys/press', token: 'a'.repeat(40), keys: [{ id: 'timer', label: 'Start the timer' }] });
      assert.deepEqual(offer.result, { kept: true });

      const phone = await pairByQr(agent.port, linkKey, agent.openPairing().pairSecret, newDeviceKey(), { deviceId: 'phone', deviceName: 'Old phone', form: 'phone' });
      assert.match(phone.agent.version, /^[0-9A-Za-z.+-]{1,32}$/);
      assert.equal(phone.agent.protocol, PROTOCOL_VERSION);
      for (const feature of [ENV_FEATURE, FILE_TRANSFER_FEATURE] as const) assert.ok(phone.agent.features?.includes(feature), feature);
      const tablet = newDeviceKey();
      const byPin = await pairByPin(agent.port, agent.openPairing().pin, tablet, { deviceId: 'tablet', deviceName: 'Old tablet', form: 'tablet' });
      byPin.raw.close();
      assert.deepEqual(Buffer.from(byPin.agentKey), Buffer.from(linkKey));
      assert.deepEqual(loadConfig(home).devices.map((d) => [d.deviceId, d.form]), [['phone', 'phone'], ['tablet', 'tablet']]);

      const ask = (method: string, params: object = {}) => askAsOldApp(version, phone, method, params);
      await ask('ping');
      const { apps } = await ask('apps.list');
      const siteKey = apps.find((a: { name: string }) => a.name === 'Groundwork: Start the timer');
      assert.ok(siteKey, 'a key a website offers is an app like any other to it');
      await ask('apps.icons', { ids: [siteKey.id] });
      await ask('fs.list');
      await ask('focus.get');
      for (const action of [
        { type: 'hotkey', modifiers: ['mod'], key: 's' },
        { type: 'text', text: 'typed' },
        { type: 'url', url: 'https://example.test' },
        { type: 'command', command: 'echo hi', mode: 'background' },
        { type: 'macro', steps: [{ action: { type: 'text', text: 'a' }, delayMs: 0 }] },
      ]) await ask('run', { action });
      await ask('vault.list');
      await ask('env.watch', { members: [] });
      await ask('env.sets.list');
      if (version === '0.5.0') {
        const ticket = await ask('file.offer', { name: 'photo.jpg', size: 1000 });
        await ask('file.cancel', { transferId: ticket.transferId });
        const file = path.join(temp('offered'), 'note.txt');
        fs.writeFileSync(file, 'hello');
        await agent.offerToDevice('phone', file);
        assert.equal((await phone.event('file.offered')).data.name, 'note.txt');
      }

      // It never shares its keys, so a website shows none of them, and it is never told about that.
      assert.deepEqual((await website.request('deck.list', {})).result, { pages: [] });
      agent.websites.add('https://second.test');
      agent.websites.remove('https://second.test');
      await ask('ping');
      checkOldEvents(version, phone);
      website.close();
      phone.close();
      const again = await connectDevice(agent.port, tablet, linkKey);
      await askAsOldApp(version, again, 'ping', {});
      checkOldEvents(version, again);
      again.close();
    } finally {
      await agent.stop();
    }
  });
}

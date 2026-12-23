/**
 * A key pressed on a website that types into its own app: the browser is in front when it is
 * pressed, so when that app does not come forward (it is slow, or the system can't raise a window)
 * the text or the clipboard would land in the website. Then nothing is typed.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { linuxActions } from '../src/actions/linux';
import { ActionRunner, type RunOrigin } from '../src/actions/runner';
import { windowsActions } from '../src/actions/windows';
import { AppCatalog } from '../src/apps/catalog';
import type { InstalledApp } from '../src/apps/types';
import { createFrontCheck, matchLinuxApp, matchMacApp, matchWindowsApp } from '../src/focus';
import { describePlan } from '../src/plan';
import type { Action, Platform } from '../src/protocol';
import { buildContext, linuxCode, macSafari, winCalculator, winCode } from './helpers/context';

const WEBSITE: RunOrigin = { website: true };

function setup(platform: 'windows' | 'linux', app: InstalledApp, isInFront?: (app: InstalledApp) => Promise<boolean>) {
  const done: string[] = [];
  const env = platform === 'linux' ? { XDG_SESSION_TYPE: 'wayland' } : {};
  const runner = new ActionRunner({
    ctx: buildContext(platform, { env, tools: ['wtype', 'ydotool'] }),
    actions: platform === 'linux' ? linuxActions : windowsActions,
    catalog: new AppCatalog(async () => [app]),
    executor: { execute: async (plan) => void done.push(...describePlan(plan).filter((line) => !/^(?:wait|require)/.test(line))) },
    runBackground: async () => assert.fail('no command'),
    log: () => {},
    ...(isInFront ? { isInFront } : {}),
  });
  return { done, run: (action: Action, origin: RunOrigin = WEBSITE) => runner.run({ action }, origin) };
}

const paste = (app: InstalledApp): Action => ({ type: 'hotkey', modifiers: ['mod'], key: 'v', focusAppId: app.entry.id });
const typed = (app: InstalledApp): Action => ({ type: 'macro', steps: [{ action: { type: 'hotkey', modifiers: ['mod'], key: 'l', focusAppId: app.entry.id }, delayMs: 0 }, { action: { type: 'text', text: 'hello' }, delayMs: 0 }] });

describe('keys of a website that type into their own app', () => {
  it('type nothing where the app can not be brought forward', async () => {
    for (const [platform, app] of [['linux', linuxCode], ['windows', winCode]] as const) {
      const cases = platform === 'linux' ? [undefined] : [undefined, async () => false];
      for (const isInFront of cases) {
        const t = setup(platform, app, isInFront);
        await assert.rejects(t.run(paste(app)), /Visual Studio Code did not come to the front, so nothing was typed/);
        assert.deepEqual(t.done, [], platform);
        await assert.rejects(t.run(typed(app)), /nothing was typed/);
        assert.equal(t.done.length, 1, 'the shortcut before it, and not the text');
      }
    }
  });

  it('type once the app is in front, and look again before every step', async () => {
    let looks = 0;
    const t = setup('windows', winCode, async (app) => (looks += 1, app === winCode && looks < 3));
    await t.run(paste(winCode));
    await t.run(typed(winCode));
    assert.equal(looks, 2);
    assert.equal(t.done.length, 3);
    await assert.rejects(t.run(typed(winCode)), /nothing was typed/);
  });

  it('are not held up for shortcuts, and a phone presses as before', async () => {
    const t = setup('linux', linuxCode);
    await t.run({ type: 'hotkey', modifiers: ['mod'], key: 's' });
    await t.run(paste(linuxCode), {});
    await t.run(typed(linuxCode), { deviceForm: 'phone' });
    assert.equal(t.done.length, 4);
  });
});

describe('which app is in front', () => {
  const check = (platform: Platform, front: { match: (apps: readonly InstalledApp[]) => ReturnType<typeof matchMacApp>; program: string } | null, env: NodeJS.ProcessEnv = {}) =>
    createFrontCheck({ platform, env, hasTool: () => true, apps: () => [], winHelper: null }, async () => front);
  const windows = (exe: string | null, aumid: string | null = null) => check('windows', { match: (apps) => matchWindowsApp(apps, { exe, aumid, name: '' }), program: `${exe} ${aumid}` });

  it('is yes for exactly that app', async () => {
    assert.equal(await windows((winCode as { targetPath: string }).targetPath)(winCode), true);
    assert.equal(await windows('C:\\x.exe', (winCalculator as { aumid: string }).aumid)(winCalculator), true);
    assert.equal(await windows('C:\\other.exe')(winCode), false);
    assert.equal(await check('windows', null)(winCode), false, 'nothing in front');
  });

  it('is no for a browser, also as the app it made of a website, and where nobody can tell', async () => {
    const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
    const asApp: InstalledApp = { platform: 'windows', kind: 'aumid', entry: { id: 'win:aumid:groundwork.test-1!App', name: 'Groundwork', hasIcon: true }, aumid: 'groundwork.test-1!App' };
    assert.equal(await windows(edge, 'groundwork.test-1!App')(asApp), false);
    const safariApp: InstalledApp = { ...(macSafari as Extract<InstalledApp, { platform: 'macos' }>), bundlePath: '/Users/ada/Applications/Groundwork.app', bundleId: 'com.apple.Safari.WebApp.1' };
    const front = { name: 'Groundwork', bundlePath: '/Users/ada/Applications/Groundwork.app', bundleId: 'com.apple.Safari.WebApp.1' };
    assert.equal(await check('macos', { match: (apps) => matchMacApp(apps, front), program: `${front.bundleId} ${front.bundlePath}` })(safariApp), false);
    const code = { match: (apps: readonly InstalledApp[]) => matchLinuxApp(apps, { wmClass: ['code', 'Code'], exeName: null }), program: '/usr/share/code/code code Code' };
    assert.equal(await check('linux', code, { XDG_SESSION_TYPE: 'x11' })(linuxCode), true);
    assert.equal(await check('linux', code, { XDG_SESSION_TYPE: 'wayland' })(linuxCode), false);
  });
});

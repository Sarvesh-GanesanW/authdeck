import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { macActions } from '../src/actions/mac';
import { windowsActions } from '../src/actions/windows';
import { ActionRunner, type RunOrigin } from '../src/actions/runner';
import { AppCatalog } from '../src/apps/catalog';
import { AgentError } from '../src/errors';
import { waylandKeysError, type FocusReturn } from '../src/focusReturn';
import type { Action } from '../src/protocol';
import { buildContext, macSafari, winCode } from './helpers/context';

/** The paths here are real ones, so on Windows these are Windows' actions. */
const onWindows = process.platform === 'win32';
const app = onWindows ? winCode : macSafari;
const realHome = fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck-focus-runner-'));

/** Records the order of focus returns and executed plans. */
function setup(returnFocus: () => Promise<void> = async () => {}) {
  const events: string[] = [];
  const focusReturn: FocusReturn = {
    supported: true,
    returnFocus: async () => {
      events.push('return focus');
      await returnFocus();
    },
  };
  const runner = new ActionRunner({
    ctx: buildContext(onWindows ? 'windows' : 'macos', { home: realHome }),
    actions: onWindows ? windowsActions : macActions,
    catalog: new AppCatalog(async () => [app]),
    executor: { execute: async () => void events.push('plan') },
    runBackground: async () => {
      events.push('background');
      return { exitCode: 0, output: '' };
    },
    log: () => {},
    focusReturn,
  });
  const run = (action: Action, origin: RunOrigin) => runner.run({ action }, origin);
  return { run, events };
}

const DECK: RunOrigin = { deviceForm: 'computer' };
const text: Action = { type: 'text', text: '123456', secret: true };
const hotkey: Action = { type: 'hotkey', modifiers: ['mod'], key: 'v' };

describe('focus return before deck keys', () => {
  it('returns focus before text (2FA codes included) and shortcuts from the computer deck', async () => {
    for (const action of [text, hotkey]) {
      const t = setup();
      await t.run(action, DECK);
      assert.deepEqual(t.events, ['return focus', 'plan'], action.type);
    }
  });

  it('leaves keys from phones, tablets and older pairings alone', async () => {
    for (const origin of [{ deviceForm: 'phone' }, { deviceForm: 'tablet' }, {}] as RunOrigin[]) {
      const t = setup();
      await t.run(text, origin);
      await t.run(hotkey, origin);
      assert.deepEqual(t.events, ['plan', 'plan'], JSON.stringify(origin));
    }
  });

  it('needs no focus return for apps, links, files, commands or shortcuts aimed at an app', async () => {
    const t = setup();
    const actions: Action[] = [
      { type: 'launch', appId: app.entry.id, appName: app.entry.name },
      { type: 'url', url: 'https://example.com' },
      { type: 'open', path: realHome },
      { type: 'command', command: 'true', mode: 'background' },
      { type: 'command', command: 'true', mode: 'terminal' },
      { type: 'hotkey', modifiers: ['mod'], key: 'l', focusAppId: app.entry.id },
    ];
    for (const action of actions) await t.run(action, DECK);
    assert.ok(!t.events.includes('return focus'), t.events.join(', '));
  });

  it('returns focus once per sequence, before its first keys', async () => {
    const t = setup();
    await t.run({ type: 'macro', steps: [{ action: { type: 'command', command: 'true', mode: 'background' }, delayMs: 0 }, { action: text, delayMs: 0 }, { action: hotkey, delayMs: 0 }] }, DECK);
    assert.deepEqual(t.events, ['background', 'return focus', 'plan', 'plan']);
  });

  it('leaves focus with an app a sequence brought forward itself', async () => {
    const t = setup();
    await t.run({ type: 'macro', steps: [{ action: { type: 'url', url: 'https://example.com' }, delayMs: 0 }, { action: text, delayMs: 0 }] }, DECK);
    assert.deepEqual(t.events, ['plan', 'plan']);
  });

  it('sends nothing when focus could not be returned, and passes the reason on', async () => {
    const t = setup(async () => {
      throw waylandKeysError();
    });
    await assert.rejects(t.run(text, DECK), (err: AgentError) => err.code === 'unsupported' && /Wayland/.test(err.message));
    assert.deepEqual(t.events, ['return focus'], 'no keys typed into the deck');
  });
});

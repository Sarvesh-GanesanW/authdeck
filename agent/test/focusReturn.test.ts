import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AgentError } from '../src/errors';
import {
  DECK_ACTIVATION_WAIT_MS,
  FOCUS_RETURN_WAIT_MS,
  createFocusReturn,
  isReturnTarget,
  parseClientStacking,
  parseFoundAsn,
  parseVisibleProcessList,
  parseX11WindowProps,
  previousFrontApp,
  type CommandRunner,
  type FocusClock,
  type FocusReturnDeps,
} from '../src/focusReturn';
import type { WinHelperRequest } from '../src/plan';
import type { WinHelperResponse } from '../src/platform/winHelper';
import type { ProcessOutcome } from '../src/proc';

// Shapes as lsappinfo printed them on macOS (the computer deck spike).
const VISIBLE = 'ASN:0x0-0x53053-"Ghostty": ASN:0x0-0xebbebb-"TextEdit": ASN:0x0-0xaecaec-"Claude": ';
const DECK_PID = 4242;
const DECK_ASN = 'ASN:0x0-0xebfebf';
const TEXTEDIT_ASN = 'ASN:0x0-0xebbebb';

/** A clock that only moves when the code under test sleeps, so waits are exact and instant. */
function fakeClock(): FocusClock & { slept: number[] } {
  let now = 0;
  const slept: number[] = [];
  return {
    slept,
    now: () => now,
    sleep: async (ms) => {
      slept.push(ms);
      now += ms;
    },
  };
}

const ok = (stdout: string): ProcessOutcome => ({ exitCode: 0, stdout, stderr: '', combined: stdout, timedOut: false });

/** Answers each command line from `answer`; records every command line it was asked to run. */
function fakeRunner(answer: (line: string) => ProcessOutcome | Error): CommandRunner & { lines: string[] } {
  const lines: string[] = [];
  const run = async (cmd: string, args: readonly string[]) => {
    const line = [cmd, ...args].join(' ');
    lines.push(line);
    const outcome = answer(line);
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
  return Object.assign(run, { lines });
}

function deps(overrides: Partial<FocusReturnDeps>): FocusReturnDeps {
  return {
    platform: 'macos',
    env: {},
    hasTool: () => true,
    ownPid: DECK_PID,
    runCommand: fakeRunner(() => ok('')),
    winHelper: null,
    hostAppName: 'AuthDeck Agent',
    clock: fakeClock(),
    ...overrides,
  };
}

const errorOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (err) {
    return err as AgentError;
  }
  assert.fail('expected an error');
};

/** macOS: the deck is in front until `open -a` is run, then `frontAfterOpen` is. */
function macDesktop(options: { frontAfterOpen?: string; visible?: string; deckInFront?: boolean; bundlePath?: string | null } = {}) {
  let front = options.deckInFront === false ? TEXTEDIT_ASN : DECK_ASN;
  const runner = fakeRunner((line) => {
    if (line === `lsappinfo find pid=${DECK_PID}`) return ok(`${DECK_ASN}-"AuthDeck Agent":\n`);
    if (line === 'lsappinfo front') return ok(`${front}:\n`); // as macOS prints it, colon included
    if (line === 'lsappinfo visibleProcessList') return ok(options.visible ?? `${DECK_ASN}-"AuthDeck Agent": ${TEXTEDIT_ASN}-"TextEdit": ASN:0x0-0x53053-"Ghostty": `);
    if (line.startsWith('lsappinfo info')) {
      const path = options.bundlePath === undefined ? '/System/Applications/TextEdit.app' : options.bundlePath;
      return ok(`"TextEdit" ${TEXTEDIT_ASN}: \n    bundleID=[ NULL ] \n    bundle path=${path ? `"${path}"` : '[ NULL ]'}\n`);
    }
    if (line.startsWith('open -a')) {
      front = options.frontAfterOpen ?? TEXTEDIT_ASN;
      return ok('');
    }
    return new Error(`unexpected command: ${line}`);
  });
  return runner;
}

describe('focus return on macOS', () => {
  it('reads the front-to-back list and the own ASN', () => {
    assert.deepEqual(parseVisibleProcessList(VISIBLE), ['ASN:0x0-0x53053', 'ASN:0x0-0xebbebb', 'ASN:0x0-0xaecaec']);
    assert.equal(parseFoundAsn('ASN:0x0-0xebfebf-"Electron":\n'), 'ASN:0x0-0xebfebf');
    assert.equal(parseFoundAsn(''), null);
  });

  it('returns to the app in front before the deck, skipping the deck itself', () => {
    const list = ['ASN:0x0-0xebfebf', 'ASN:0x0-0xebbebb', 'ASN:0x0-0x53053'];
    assert.equal(previousFrontApp(list, 'ASN:0x0-0xebfebf'), 'ASN:0x0-0xebbebb');
    assert.equal(previousFrontApp(['ASN:0x0-0xebfebf'], 'ASN:0x0-0xebfebf'), null, 'nothing else is open');
  });

  it('brings the previous app forward with open -a and waits until it is in front', async () => {
    const runner = macDesktop();
    const clock = fakeClock();
    const focus = createFocusReturn(deps({ runCommand: runner, clock }));
    assert.equal(focus.supported, true);
    await focus.returnFocus();
    assert.ok(runner.lines.includes('open -a /System/Applications/TextEdit.app'), runner.lines.join('\n'));
    assert.equal(runner.lines.filter((line) => line.startsWith('open')).length, 1);
    assert.equal(runner.lines.at(-1), 'lsappinfo front', 'checks that the app came back');
    assert.deepEqual(clock.slept, [150], 'only the settle wait: the deck and the app were in front at the first look');
  });

  it('does nothing when the deck is not in front, after waiting briefly for the click to land', async () => {
    const runner = macDesktop({ deckInFront: false });
    const clock = fakeClock();
    await createFocusReturn(deps({ runCommand: runner, clock })).returnFocus();
    assert.ok(!runner.lines.some((line) => line.startsWith('open')), 'nothing is brought forward');
    assert.equal(clock.slept.reduce((a, b) => a + b, 0), DECK_ACTIVATION_WAIT_MS);
  });

  it('fails clearly when the app never comes back, within the bounded wait', async () => {
    const runner = macDesktop({ frontAfterOpen: DECK_ASN });
    const clock = fakeClock();
    const err = await errorOf(createFocusReturn(deps({ runCommand: runner, clock })).returnFocus());
    assert.equal(err.code, 'failed');
    assert.match(err.message, /didn't come back to the front/);
    assert.match(err.hint ?? '', /Click into the app, then press the key again/);
    assert.equal(clock.slept.reduce((a, b) => a + b, 0), FOCUS_RETURN_WAIT_MS);
  });

  it('says so when no other app is open', async () => {
    const runner = macDesktop({ visible: `${DECK_ASN}-"AuthDeck Agent": ` });
    const err = await errorOf(createFocusReturn(deps({ runCommand: runner })).returnFocus());
    assert.equal(err.code, 'not_found');
    assert.match(err.hint ?? '', /press the key again/);
  });

  it('refuses an app without a bundle instead of guessing', async () => {
    const runner = macDesktop({ bundlePath: null });
    const err = await errorOf(createFocusReturn(deps({ runCommand: runner })).returnFocus());
    assert.match(err.message, /can't bring TextEdit back/);
    assert.ok(!runner.lines.some((line) => line.startsWith('open')));
  });
});

/** Windows helper: the deck's window 100 is in front until raiseWindow, then `frontAfterRaise` is. */
function winDesktop(options: { frontAfterRaise?: string; below?: string | null; frontPid?: number } = {}) {
  const requests: WinHelperRequest[] = [];
  let front = { window: '100', pid: options.frontPid ?? DECK_PID };
  const helper = {
    request: async (request: WinHelperRequest): Promise<WinHelperResponse> => {
      requests.push(request);
      switch (request.op) {
        case 'frontWindow':
          return { id: '1', ok: true, ...front };
        case 'windowBelow':
          return options.below === null ? { id: '1', ok: false, error: 'not_found' } : { id: '1', ok: true, window: options.below ?? '200' };
        case 'raiseWindow':
          front = { window: options.frontAfterRaise ?? request.window, pid: 77 };
          return { id: '1', ok: true };
        default:
          throw new Error(`unexpected request ${request.op}`);
      }
    },
  };
  return { helper, requests };
}

describe('focus return on Windows', () => {
  it('raises the window below the deck in the z-order and waits for it', async () => {
    const { helper, requests } = winDesktop();
    await createFocusReturn(deps({ platform: 'windows', winHelper: helper })).returnFocus();
    assert.deepEqual(
      requests.filter((r) => r.op !== 'frontWindow'),
      [
        { op: 'windowBelow', window: '100', pid: DECK_PID },
        { op: 'raiseWindow', window: '200' },
      ],
    );
  });

  it('does nothing when another process is in front', async () => {
    const { helper, requests } = winDesktop({ frontPid: 77 });
    await createFocusReturn(deps({ platform: 'windows', winHelper: helper })).returnFocus();
    assert.ok(requests.every((r) => r.op === 'frontWindow'));
  });

  it('fails when there is no other window or it never comes forward', async () => {
    const none = winDesktop({ below: null });
    assert.equal((await errorOf(createFocusReturn(deps({ platform: 'windows', winHelper: none.helper })).returnFocus())).code, 'not_found');
    const stuck = winDesktop({ frontAfterRaise: '100' });
    assert.match((await errorOf(createFocusReturn(deps({ platform: 'windows', winHelper: stuck.helper })).returnFocus())).message, /didn't come back/);
  });

  it('aborts cleanly without calling windowBelow when focus leaves the deck or HWND is 0 before previous()', async () => {
    for (const secondFront of [
      { window: '200', pid: 77 },
      { window: '0', pid: 0 },
      { window: '0', pid: DECK_PID },
    ]) {
      const requests: WinHelperRequest[] = [];
      let calls = 0;
      const helper = {
        request: async (request: WinHelperRequest): Promise<WinHelperResponse> => {
          requests.push(request);
          if (request.op === 'frontWindow') {
            calls += 1;
            return calls === 1 ? { id: '1', ok: true, window: '100', pid: DECK_PID } : { id: '2', ok: true, ...secondFront };
          }
          throw new Error(`should not have called ${request.op}`);
        },
      };
      await createFocusReturn(deps({ platform: 'windows', winHelper: helper })).returnFocus();
      assert.deepEqual(
        requests.map((r) => r.op),
        ['frontWindow', 'frontWindow'],
      );
    }
  });

  it('does not treat HWND 0 as deckInFront even if pid matched', async () => {
    const requests: WinHelperRequest[] = [];
    const helper = {
      request: async (request: WinHelperRequest): Promise<WinHelperResponse> => {
        requests.push(request);
        if (request.op === 'frontWindow') return { id: '1', ok: true, window: '0', pid: DECK_PID };
        throw new Error(`unexpected ${request.op}`);
      },
    };
    await createFocusReturn(deps({ platform: 'windows', winHelper: helper })).returnFocus();
    assert.ok(requests.every((r) => r.op === 'frontWindow'));
  });
});

const STACKING = '_NET_CLIENT_LIST_STACKING(WINDOW): window id # 0x1a00003, 0x2200007, 0x3c00004, 0x4400001\n';
const xprops = (pid: number | null, extra = '') =>
  `${pid === null ? '_NET_WM_PID:  not found.' : `_NET_WM_PID(CARDINAL) = ${pid}`}\n_NET_WM_STATE(ATOM) = ${extra}\n_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_NORMAL\n`;

describe('focus return on Linux X11', () => {
  it('reads the stacking list top first and window properties', () => {
    assert.deepEqual(parseClientStacking(STACKING), ['0x4400001', '0x3c00004', '0x2200007', '0x1a00003']);
    assert.deepEqual(parseClientStacking('_NET_CLIENT_LIST_STACKING:  not found.\n'), []);
    assert.deepEqual(parseX11WindowProps(xprops(10, '_NET_WM_STATE_HIDDEN')), { pid: 10, hidden: true, furniture: false });
    assert.deepEqual(parseX11WindowProps('_NET_WM_PID:  not found.\n_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_DOCK\n'), { pid: null, hidden: false, furniture: true });
    assert.equal(isReturnTarget({ pid: DECK_PID, hidden: false, furniture: false }, DECK_PID), false);
    assert.equal(isReturnTarget({ pid: null, hidden: false, furniture: false }, DECK_PID), true);
  });

  function x11Desktop(activeAfter = String(0x2200007)) {
    let active = String(0x4400001); // the deck's window
    const runner = fakeRunner((line) => {
      if (line === 'xdotool getactivewindow') return ok(`${active}\n`);
      if (line === `xdotool getwindowpid ${0x4400001}`) return ok(`${DECK_PID}\n`);
      if (line.startsWith('xdotool getwindowpid')) return ok('77\n');
      if (line === 'xprop -root _NET_CLIENT_LIST_STACKING') return ok(STACKING);
      if (line.startsWith('xprop -id 0x4400001')) return ok(xprops(DECK_PID)); // the deck
      if (line.startsWith('xprop -id 0x3c00004')) return ok(xprops(55, '_NET_WM_STATE_HIDDEN')); // minimized
      if (line.startsWith('xprop -id 0x2200007')) return ok(xprops(77)); // the editor
      if (line.startsWith('xdotool windowactivate --sync')) {
        active = activeAfter;
        return ok('');
      }
      return new Error(`unexpected command: ${line}`);
    });
    return runner;
  }

  it('activates the topmost window of another app, skipping the deck and minimized windows', async () => {
    const runner = x11Desktop();
    await createFocusReturn(deps({ platform: 'linux', env: { XDG_SESSION_TYPE: 'x11' }, runCommand: runner })).returnFocus();
    assert.ok(runner.lines.includes(`xdotool windowactivate --sync ${0x2200007}`), runner.lines.join('\n'));
    assert.ok(!runner.lines.some((line) => line.startsWith('xprop -id 0x1a00003')), 'stops at the first match');
  });

  it('fails when the window never becomes active', async () => {
    const runner = x11Desktop(String(0x4400001));
    const err = await errorOf(createFocusReturn(deps({ platform: 'linux', env: { XDG_SESSION_TYPE: 'x11' }, runCommand: runner })).returnFocus());
    assert.match(err.message, /didn't come back/);
  });

  it('names the missing tool', async () => {
    const noXdotool = createFocusReturn(deps({ platform: 'linux', env: { XDG_SESSION_TYPE: 'x11' }, hasTool: () => false }));
    assert.equal((await errorOf(noXdotool.returnFocus())).code, 'missing_tool');
    const enoent = Object.assign(new Error('spawn xprop ENOENT'), { code: 'ENOENT' });
    const runner = fakeRunner((line) => {
      if (line === 'xdotool getactivewindow') return ok(`${0x4400001}\n`);
      if (line.startsWith('xdotool getwindowpid')) return ok(`${DECK_PID}\n`);
      return enoent;
    });
    const err = await errorOf(createFocusReturn(deps({ platform: 'linux', env: { XDG_SESSION_TYPE: 'x11' }, runCommand: runner })).returnFocus());
    assert.equal(err.code, 'missing_tool');
    assert.match(err.message, /^xprop is not installed/);
  });

  it('tolerates transient empty active window, missing _NET_WM_PID, and BadWindow in xprop', async () => {
    const fail = (stderr: string): ProcessOutcome => ({ exitCode: 1, stdout: '', stderr, combined: stderr, timedOut: false });
    let activeCalls = 0;
    let active = String(0x4400001);
    const runner = fakeRunner((line) => {
      if (line === 'xdotool getactivewindow') {
        activeCalls += 1;
        if (activeCalls === 1) return fail('XGetWindowProperty[_NET_ACTIVE_WINDOW] failed (code=1)');
        if (activeCalls === 2) return ok('999999\n'); // window with no _NET_WM_PID
        return ok(`${active}\n`);
      }
      if (line === 'xdotool getwindowpid 999999') return fail('window 999999 has no pid associated with it.');
      if (line === `xdotool getwindowpid ${0x4400001}`) return ok(`${DECK_PID}\n`);
      if (line === 'xprop -root _NET_CLIENT_LIST_STACKING') return ok(STACKING);
      if (line.startsWith('xprop -id 0x4400001')) return ok(xprops(DECK_PID));
      if (line.startsWith('xprop -id 0x3c00004')) return fail('X Error of failed request:  BadWindow (invalid Window parameter)');
      if (line.startsWith('xprop -id 0x2200007')) return ok(xprops(77));
      if (line.startsWith('xdotool windowactivate --sync')) {
        active = String(0x2200007);
        return ok('');
      }
      return new Error(`unexpected command: ${line}`);
    });
    await createFocusReturn(deps({ platform: 'linux', env: { XDG_SESSION_TYPE: 'x11' }, runCommand: runner })).returnFocus();
    assert.ok(runner.lines.includes(`xdotool windowactivate --sync ${0x2200007}`));
  });

  it('still fails with unsupported on X11 display connection errors', async () => {
    const fail = (stderr: string): ProcessOutcome => ({ exitCode: 1, stdout: '', stderr, combined: stderr, timedOut: false });
    const runner = fakeRunner(() => fail("Error: Can't open display: (null)"));
    const err = await errorOf(createFocusReturn(deps({ platform: 'linux', env: { XDG_SESSION_TYPE: 'x11' }, runCommand: runner })).returnFocus());
    assert.equal(err.code, 'unsupported');
  });
});

describe('focus return on Wayland', () => {
  it('is unsupported and says to use a phone or an X11 session, without running anything', async () => {
    const runner = fakeRunner(() => new Error('nothing may run'));
    const focus = createFocusReturn(deps({ platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland' }, runCommand: runner }));
    assert.equal(focus.supported, false);
    const err = await errorOf(focus.returnFocus());
    assert.equal(err.code, 'unsupported');
    assert.equal(err.message, "On Wayland, keys pressed in the deck can't reach the app you were in.");
    assert.match(err.hint ?? '', /phone, or switch to an X11 session/);
    assert.deepEqual(runner.lines, []);
  });
});

describe('Windows helper contract for focus return', () => {
  it('answers every op focus return sends, with the C# methods it calls', async () => {
    const { winHelperScript } = await import('../src/platform/winHelper');
    const script = winHelperScript();
    for (const [op, signature] of [
      ['frontWindow', 'public static AuthDeckFrontWindow FrontWindow()'],
      ['windowBelow', 'public static string WindowBelow(string window, uint deckPid)'],
      ['raiseWindow', 'public static void RaiseWindow(string window)'],
    ]) {
      assert.ok(script.includes(`'${op}' {`), `the helper loop handles ${op}`);
      assert.ok(script.includes(signature!), `C# defines ${signature}`);
    }
    assert.ok(script.includes('if (start == IntPtr.Zero) return null;'), 'WindowBelow guards against IntPtr.Zero');
  });
});

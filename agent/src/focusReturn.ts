/**
 * Focus return for the computer deck. A click on the deck window makes AuthDeck Agent the app in
 * front, so a shortcut, typed text or 2FA code sent then would land in the deck. Before such an
 * action from a device paired as `form: 'computer'`, the agent brings back the app that was in
 * front before the deck, waits until it is, then acts. Phones and tablets are never affected.
 *
 * Spiked on macOS 27 with Electron 45.3.3 (docs/computer-deck.md, "Keys act on the app you were
 * in"): `type: 'panel'` and `focusable: false` both still make the app active on a click, so a
 * non-activating window is not available without native code.
 *
 * Per platform:
 * - macOS: `lsappinfo visibleProcessList` lists apps front to back; the first one that isn't this
 *   process is the target. It comes forward with `open -a <bundle path>`, the same step the
 *   "shortcut in app" keys use (no Automation permission). `lsappinfo setfront` is refused for
 *   other apps (permErr -54), so it is not used.
 * - Windows: the helper walks the z-order down from the deck window (GetWindow GW_HWNDNEXT) to
 *   the first visible, unowned top-level window of another process and calls SetForegroundWindow,
 *   which Windows allows because this process owns the foreground right after the click.
 * - Linux X11: `_NET_CLIENT_LIST_STACKING` (bottom to top) gives the topmost window of another
 *   process (`_NET_WM_PID`); `xdotool windowactivate --sync` brings it forward.
 * - Linux Wayland: no app may move focus, so `supported` is false (the deck learns it from
 *   FocusInfo.supported, which is false there too) and 2FA keys copy the code instead of typing it.
 *
 * The deck is this process: the agent runs inside AuthDeck Agent, so `ownPid` is the deck's.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { AgentError } from './errors';
import { classifyFailure } from './failures';
import { parseLsappinfo } from './focus';
import { linuxSession } from './host';
import { FOCUS_SETTLE_MS, type FailureStyle, type WinHelperRequest } from './plan';
import type { WinHelperResponse } from './platform/winHelper';
import { isSpawnNotFound, type ProcessOptions, type ProcessOutcome } from './proc';
import type { Platform } from './protocol';
import { missingTool } from './tools';

/** How long to wait for the deck to finish becoming the app in front before handing focus back. */
export const DECK_ACTIVATION_WAIT_MS = 300;
/** How long the app the person was in may take to come back to the front. */
export const FOCUS_RETURN_WAIT_MS = 1000;
/** How often the front app is looked at while waiting. */
const FOCUS_POLL_MS = 50;
const PROBE_TIMEOUT_MS = 3000;
const RETURN_PURPOSE = 'bring back the app you were in';

export interface FocusReturn {
  /** False where focus can't be moved (Wayland); actions then go to whatever is in front. */
  readonly supported: boolean;
  /**
   * Brings back the app that was in front before the deck. Resolves once it is in front (or at
   * once when the deck isn't in front, so nothing needs returning); rejects with an AgentError
   * ('unsupported' or 'failed') that says to click into the app and press the key again.
   */
  returnFocus(): Promise<void>;
}

/** ASNs from `lsappinfo visibleProcessList`, front to back. */
export function parseVisibleProcessList(output: string): string[] {
  return output.match(/ASN:0x[0-9a-f]+-0x[0-9a-f]+/gi) ?? [];
}

/** The ASN `lsappinfo find pid=<pid>` or `lsappinfo front` printed, or null. */
export function parseFoundAsn(output: string): string | null {
  return /ASN:0x[0-9a-f]+-0x[0-9a-f]+/i.exec(output)?.[0] ?? null;
}

/** The app in front before this one: the first visible app that isn't `ownAsn`. */
export function previousFrontApp(frontToBack: readonly string[], ownAsn: string | null): string | null {
  return frontToBack.find((asn) => asn !== ownAsn) ?? null;
}

/** Window ids from `xprop -root _NET_CLIENT_LIST_STACKING`, top first (xprop prints bottom to top). */
export function parseClientStacking(output: string): string[] {
  const list = /_NET_CLIENT_LIST_STACKING\(WINDOW\): window id #(.*)$/m.exec(output)?.[1] ?? '';
  return (list.match(/0x[0-9a-f]+/gi) ?? []).reverse();
}

export interface X11WindowProps {
  pid: number | null;
  /** Minimized (_NET_WM_STATE_HIDDEN). */
  hidden: boolean;
  /** A panel, dock or desktop window: never the app someone was typing in. */
  furniture: boolean;
}

const X11_FURNITURE_TYPES = /_NET_WM_WINDOW_TYPE_(DOCK|DESKTOP|TOOLBAR|MENU|SPLASH|NOTIFICATION)\b/;

/** `xprop -id <id> _NET_WM_PID _NET_WM_STATE _NET_WM_WINDOW_TYPE`. */
export function parseX11WindowProps(output: string): X11WindowProps {
  const pid = /^_NET_WM_PID\(CARDINAL\) = (\d+)/m.exec(output)?.[1];
  const state = /^_NET_WM_STATE\(ATOM\) = (.*)$/m.exec(output)?.[1] ?? '';
  const type = /^_NET_WM_WINDOW_TYPE\(ATOM\) = (.*)$/m.exec(output)?.[1] ?? '';
  return { pid: pid ? Number(pid) : null, hidden: /_NET_WM_STATE_HIDDEN\b/.test(state), furniture: X11_FURNITURE_TYPES.test(type) };
}

/**
 * The window to return to: the topmost one that is not the deck's, minimized or desktop
 * furniture. A window that doesn't name its process (no _NET_WM_PID) is taken as another app's:
 * Chromium, and so the deck, always sets it.
 */
export function isReturnTarget(props: X11WindowProps, deckPid: number): boolean {
  return props.pid !== deckPid && !props.hidden && !props.furniture;
}

/** What returning focus needs from one desktop. Window or app ids are opaque strings. */
interface FocusMover {
  deckInFront(): Promise<boolean>;
  /** The app or window that was in front before the deck, or null when there is none. */
  previous(): Promise<string | null>;
  bringForward(target: string): Promise<void>;
  isInFront(target: string): Promise<boolean>;
}

export interface FocusClock {
  sleep(ms: number): Promise<void>;
  now(): number;
}

const REAL_CLOCK: FocusClock = { sleep: (ms) => sleep(ms), now: () => Date.now() };

export type CommandRunner = (cmd: string, args: readonly string[], options?: ProcessOptions) => Promise<ProcessOutcome>;

export interface FocusReturnDeps {
  platform: Platform;
  env: NodeJS.ProcessEnv;
  hasTool: (name: string) => boolean;
  /** The deck's process: the agent runs inside AuthDeck Agent, so this is process.pid. */
  ownPid: number;
  runCommand: CommandRunner;
  /** Only on Windows. */
  winHelper: { request(request: WinHelperRequest): Promise<WinHelperResponse> } | null;
  /** Named in macOS permission hints. */
  hostAppName: string;
  clock?: FocusClock;
}

export function waylandKeysError(): AgentError {
  return new AgentError(
    'unsupported',
    "On Wayland, keys pressed in the deck can't reach the app you were in.",
    'Use them from a phone, or switch to an X11 session.',
  );
}

function noAppToReturnTo(): AgentError {
  return new AgentError('not_found', "There's no other app open for the keys to go to.", 'Open the app, click where the keys should go, then press the key again.');
}

function didNotComeBack(): AgentError {
  return new AgentError(
    'failed',
    "The app you were in didn't come back to the front, so AuthDeck didn't send the keys.",
    'Click into the app, then press the key again.',
  );
}

/** Polls until `check` passes or `waitMs` runs out; true when it passed. */
async function waitUntil(check: () => Promise<boolean>, waitMs: number, clock: FocusClock): Promise<boolean> {
  const deadline = clock.now() + waitMs;
  for (;;) {
    if (await check()) return true;
    const left = deadline - clock.now();
    if (left <= 0) return false;
    await clock.sleep(Math.min(FOCUS_POLL_MS, left));
  }
}

async function returnFocusWith(mover: FocusMover, clock: FocusClock): Promise<void> {
  // The run request can arrive before the click has finished making the deck the app in front.
  if (!(await waitUntil(() => mover.deckInFront(), DECK_ACTIVATION_WAIT_MS, clock))) return;
  const target = await mover.previous();
  if (target === null) throw noAppToReturnTo();
  await mover.bringForward(target);
  if (!(await waitUntil(() => mover.isInFront(target), FOCUS_RETURN_WAIT_MS, clock))) throw didNotComeBack();
  // Give the app a moment to put the cursor back in the field it had focused, as the
  // "shortcut in app" keys do after bringing an app forward.
  await clock.sleep(FOCUS_SETTLE_MS);
}

/** Runs a probe and returns its stdout; a missing tool, a timeout or a failure is an AgentError. */
function commandOutput(deps: FocusReturnDeps, failure: FailureStyle) {
  return async (cmd: string, args: readonly string[], purpose: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<string> => {
    let outcome: ProcessOutcome;
    try {
      outcome = await deps.runCommand(cmd, args, { timeoutMs, tailChars: 4000 });
    } catch (err) {
      if (isSpawnNotFound(err)) throw missingTool(cmd, purpose);
      throw err;
    }
    if (outcome.timedOut) throw new AgentError('failed', `${cmd} took too long to ${purpose}.`, 'Click into the app, then press the key again.');
    if (outcome.exitCode !== 0) throw classifyFailure(failure, cmd, purpose, outcome.stderr || outcome.stdout, deps.hostAppName);
    return outcome.stdout;
  };
}

function macMover(deps: FocusReturnDeps): FocusMover {
  const output = commandOutput(deps, 'plain');
  let ownAsn: string | null = null;
  const deckAsn = async () => (ownAsn ??= parseFoundAsn(await output('lsappinfo', ['find', `pid=${deps.ownPid}`], 'find the deck')));
  // `lsappinfo front` prints the ASN with a trailing colon (`ASN:0x0-0x53053:`).
  const front = async () => parseFoundAsn(await output('lsappinfo', ['front'], 'see which app is in front'));
  return {
    async deckInFront() {
      const deck = await deckAsn();
      return deck !== null && (await front()) === deck;
    },
    async previous() {
      return previousFrontApp(parseVisibleProcessList(await output('lsappinfo', ['visibleProcessList'], 'list the open apps')), await deckAsn());
    },
    async bringForward(asn) {
      const app = parseLsappinfo(await output('lsappinfo', ['info', '-only', 'name', '-only', 'bundlepath', asn], 'look up the app you were in'));
      if (!app.bundlePath) {
        throw new AgentError('failed', `AuthDeck can't bring ${app.name || 'the app you were in'} back to the front.`, 'Click into the app, then press the key again.');
      }
      await output('open', ['-a', app.bundlePath], `bring ${app.name || 'the app you were in'} to the front`);
    },
    async isInFront(asn) {
      return (await front()) === asn;
    },
  };
}

function windowsMover(deps: FocusReturnDeps): FocusMover {
  const helper = deps.winHelper;
  if (!helper) throw new Error('The Windows helper is only available on Windows.');
  const ask = async (request: WinHelperRequest, purpose: string): Promise<WinHelperResponse> => {
    const response = await helper.request(request);
    if (response.ok || response.error === 'not_found') return response;
    throw new AgentError('failed', `Could not ${purpose}: ${response.error ?? 'unknown error'}`, 'Click into the app, then press the key again.');
  };
  const front = () => ask({ op: 'frontWindow' }, 'see which window is in front');
  return {
    async deckInFront() {
      return (await front()).pid === deps.ownPid;
    },
    async previous() {
      const deckWindow = (await front()).window;
      if (!deckWindow) return null;
      const below = await ask({ op: 'windowBelow', window: deckWindow, pid: deps.ownPid }, 'find the window you were in');
      return below.ok ? (below.window ?? null) : null;
    },
    async bringForward(window) {
      await ask({ op: 'raiseWindow', window }, RETURN_PURPOSE);
    },
    async isInFront(window) {
      return (await front()).window === window;
    },
  };
}

function x11Mover(deps: FocusReturnDeps): FocusMover {
  const output = commandOutput(deps, 'xdotool');
  const activeWindow = async () => (await output('xdotool', ['getactivewindow'], 'see which window is in front')).trim();
  return {
    async deckInFront() {
      const active = await activeWindow();
      if (!/^\d+$/.test(active)) return false;
      return (await output('xdotool', ['getwindowpid', active], 'see which app is in front')).trim() === String(deps.ownPid);
    },
    async previous() {
      const stacking = parseClientStacking(await output('xprop', ['-root', '_NET_CLIENT_LIST_STACKING'], 'list the open windows'));
      for (const id of stacking) {
        const props = parseX11WindowProps(await output('xprop', ['-id', id, '_NET_WM_PID', '_NET_WM_STATE', '_NET_WM_WINDOW_TYPE'], 'look at an open window'));
        if (isReturnTarget(props, deps.ownPid)) return String(Number.parseInt(id, 16));
      }
      return null;
    },
    async bringForward(window) {
      await output('xdotool', ['windowactivate', '--sync', window], RETURN_PURPOSE, FOCUS_RETURN_WAIT_MS);
    },
    async isInFront(window) {
      return (await activeWindow()) === window;
    },
  };
}

/** Focus return for this desktop. Wayland gets one that refuses, since no app may move focus there. */
export function createFocusReturn(deps: FocusReturnDeps): FocusReturn {
  const clock = deps.clock ?? REAL_CLOCK;
  if (deps.platform === 'linux' && linuxSession(deps.env) === 'wayland') {
    return {
      supported: false,
      returnFocus: () => Promise.reject(waylandKeysError()),
    };
  }
  const mover = { macos: macMover, windows: windowsMover, linux: x11Mover }[deps.platform](deps);
  return {
    supported: true,
    returnFocus: async () => {
      if (deps.platform === 'linux' && !deps.hasTool('xdotool')) throw missingTool('xdotool', RETURN_PURPOSE);
      await returnFocusWith(mover, clock);
    },
  };
}

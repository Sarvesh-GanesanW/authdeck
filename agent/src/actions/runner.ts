import path from 'node:path';
import fs from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AppCatalog } from '../apps/catalog';
import type { InstalledApp } from '../apps/types';
import type { SiteKeys } from '../deck/siteKeys';
import { AgentError } from '../errors';
import type { ExecuteOptions, Executor } from '../executor';
import type { FocusReturn } from '../focusReturn';
import { resolveUserPath } from '../host';
import { APP_START_WAIT_MS, type Plan } from '../plan';
import type { Action, CommandAction, DeviceForm, RunResult, StepAction } from '../protocol';
import { DEFAULT_COMMAND_TIMEOUT_SEC, type BackgroundOutcome } from './background';
import type { BuildContext, PlatformActions, ShellInvocation } from './context';
import { normalizeUrl } from './url';
import { validateAction } from './validate';
import { windowsOpenWithIsDirect } from './windows';

export interface RunnerDeps {
  ctx: BuildContext;
  actions: PlatformActions;
  catalog: AppCatalog;
  executor: Executor;
  runBackground: (shell: ShellInvocation, cwd: string, timeoutSec: number) => Promise<BackgroundOutcome>;
  log: (line: string) => void;
  /** Keys of allowed websites, which the phone opens like an app. */
  siteKeys?: SiteKeys;
  /** Brings back the app the person was in before keys from the computer deck; absent in tests that don't need it. */
  focusReturn?: FocusReturn;
}

/** Who sent the action. */
export interface RunOrigin {
  /** The sending device's form; 'computer' is the deck window on this computer. */
  deviceForm?: DeviceForm;
}

/** Steps that can start an app, so a later step aimed at that app waits for it to come up. */
const APP_STARTING_STEPS: ReadonlySet<StepAction['type']> = new Set(['launch', 'open', 'command', 'url']);

type SingleStep = Exclude<Action, { type: 'macro' }>;

/** Keys that go to whatever app is in front. */
function sendsKeysToFrontApp(action: SingleStep): boolean {
  return action.type === 'text' || (action.type === 'hotkey' && !action.focusAppId);
}

/** Steps that put an app in front themselves; keys after them are meant for that app. */
function bringsAppForward(action: SingleStep): boolean {
  if (action.type === 'command') return action.mode === 'terminal';
  return action.type === 'launch' || action.type === 'open' || action.type === 'url' || (action.type === 'hotkey' && Boolean(action.focusAppId));
}

/**
 * A click on the computer deck makes AuthDeck Agent the app in front. Before the first keys of a
 * run from the deck, focus goes back to the app that was in front before it; once it has, or a
 * step has put an app in front on purpose, the rest of the run leaves focus alone.
 */
class DeckFocus {
  private pending: boolean;

  constructor(private readonly focusReturn: FocusReturn | undefined) {
    this.pending = focusReturn !== undefined;
  }

  async beforeStep(action: SingleStep): Promise<void> {
    if (!this.pending || !this.focusReturn) return;
    if (sendsKeysToFrontApp(action)) {
      this.pending = false;
      await this.focusReturn.returnFocus();
    } else if (bringsAppForward(action)) {
      this.pending = false;
    }
  }
}

/** A relative path is taken relative to the page folder when there is one. */
function relativeTo(input: string, base: string | undefined, platform: string): string {
  if (!base) return input;
  const api = platform === 'windows' ? path.win32 : path.posix;
  if (input === '~' || input.startsWith('~/') || input.startsWith('~\\') || api.isAbsolute(input)) return input;
  return api.join(base, input);
}

/** Validates an action from the tablet, checks what it refers to exists, and carries it out. */
export class ActionRunner {
  constructor(private readonly deps: RunnerDeps) {}

  /** `params` comes straight from the tablet (shape of RunParams, unchecked). */
  async run(params: { action?: unknown; cwd?: unknown }, origin: RunOrigin = {}): Promise<RunResult> {
    const started = Date.now();
    const action = validateAction(params.action);
    const defaultCwd = typeof params.cwd === 'string' && params.cwd.trim() !== '' ? params.cwd : undefined;
    const focus = new DeckFocus(origin.deviceForm === 'computer' ? this.deps.focusReturn : undefined);
    const extra = action.type === 'macro' ? await this.runMacro(action.steps, defaultCwd, focus) : await this.runStep(action, defaultCwd, focus);
    return { durationMs: Date.now() - started, ...extra };
  }

  private async runMacro(steps: { action: StepAction; delayMs: number }[], defaultCwd: string | undefined, focus: DeckFocus): Promise<Partial<RunResult>> {
    const notes: string[] = [];
    for (const [index, step] of steps.entries()) {
      const mayHaveStartedApp = steps.slice(0, index).some((earlier) => APP_STARTING_STEPS.has(earlier.action.type));
      try {
        const res = await this.runStep(step.action, defaultCwd, focus, mayHaveStartedApp ? APP_START_WAIT_MS : 0);
        if (res.note) notes.push(`Step ${index + 1}: ${res.note}`);
      } catch (err) {
        const cause = err instanceof AgentError ? err : new AgentError('failed', (err as Error).message);
        throw new AgentError(cause.code, `Step ${index + 1} of ${steps.length} (${step.action.type}) failed: ${cause.message}`, cause.hint, cause.permission);
      }
      if (index < steps.length - 1 && step.delayMs > 0) await sleep(step.delayMs);
    }
    return notes.length ? { note: notes.join(' ') } : {};
  }

  /** `startWaitMs`: how long a step aimed at an app waits for it to start (an earlier step may have started it). */
  private async runStep(action: SingleStep, defaultCwd: string | undefined, focus: DeckFocus, startWaitMs = 0): Promise<Partial<RunResult>> {
    const { actions, ctx } = this.deps;
    await focus.beforeStep(action);
    switch (action.type) {
      case 'launch':
        if (this.deps.siteKeys?.has(action.appId)) {
          const { url, note } = await this.deps.siteKeys.press(action.appId);
          if (url) await this.execute(actions.url(normalizeUrl(url), ctx));
          return note ? { note } : {};
        }
        return this.execute(actions.launch(await this.app(action.appId, action.appName), ctx));
      case 'hotkey': {
        const focus = action.focusAppId ? actions.focus(await this.app(action.focusAppId), ctx, startWaitMs) : [];
        return this.execute([...focus, ...actions.hotkey(action.modifiers, action.key, ctx)]);
      }
      case 'text':
        return this.execute(actions.text(action.text, action.pressEnter === true, ctx), { secret: action.secret === true, typesText: true });
      case 'command':
        return this.command(action, defaultCwd);
      case 'url':
        return this.execute(actions.url(normalizeUrl(action.url), ctx));
      case 'open': {
        const target = await this.existingPath(relativeTo(action.path, defaultCwd, ctx.platform), 'file or folder');
        const withApp = action.withAppId ? await this.app(action.withAppId) : undefined;
        let note: string | undefined;
        if (withApp && ctx.platform === 'windows' && !windowsOpenWithIsDirect(withApp)) {
          note = `${withApp.entry.name} can't be handed a file directly, so ${target} opened with its default app.`;
          this.deps.log(`  ${note}`);
        }
        await this.execute(actions.open(target, withApp, ctx));
        return note ? { note } : {};
      }
    }
  }

  private async command(action: CommandAction, defaultCwd: string | undefined): Promise<Partial<RunResult>> {
    const { actions, ctx } = this.deps;
    const cwd = await this.existingPath(action.cwd ?? defaultCwd ?? '~', 'folder', true);
    if (action.mode === 'terminal') return this.execute(actions.terminal(action.command, cwd, ctx));
    const outcome = await this.deps.runBackground(actions.background(action.command, ctx), cwd, action.timeoutSec ?? DEFAULT_COMMAND_TIMEOUT_SEC);
    return { exitCode: outcome.exitCode, output: outcome.output };
  }

  private async execute(plan: Plan, options: ExecuteOptions = {}): Promise<Partial<RunResult>> {
    await this.deps.executor.execute(plan, options);
    return {};
  }

  private async app(appId: string, appName?: string): Promise<InstalledApp> {
    const app = await this.deps.catalog.get(appId);
    if (!app) {
      throw new AgentError('not_found', `${appName || 'That app'} is not installed on this computer anymore.`, 'Edit the key and pick the app again.');
    }
    return app;
  }

  private async existingPath(input: string, what: string, mustBeFolder = false): Promise<string> {
    const { ctx } = this.deps;
    const resolved = resolveUserPath(input, ctx.home, ctx.platform);
    const stat = await fs.stat(resolved).catch(() => null);
    if (!stat) throw new AgentError('not_found', `The ${what} ${resolved} does not exist on this computer.`);
    if (mustBeFolder && !stat.isDirectory()) throw new AgentError('not_found', `${resolved} is not a folder.`);
    return resolved;
  }
}

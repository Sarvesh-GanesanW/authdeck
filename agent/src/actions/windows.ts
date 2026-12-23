import path from 'node:path';
import type { InstalledApp } from '../apps/types';
import { AgentError } from '../errors';
import { FOCUS_SETTLE_MS, type OsStep, type Plan } from '../plan';
import { expectApp, type BuildContext, type PlatformActions, type ShellInvocation } from './context';
import { VK_RETURN, WIN_MODIFIER_VK, mapModifiers, winKeyCode } from './keys';
import { cmdQuotePath, psQuote } from './quote';

const win = path.win32;
const TERMINAL_TITLE = 'AuthDeck';
/** cmd takes lines of 8191 characters; a longer one filled in from a variable it drops without a word. */
const CMD_MAX_COMMAND = 8100;
/**
 * A hidden console starts in the old code page of the country, which has no letters of other
 * languages, and the output is read as UTF-8. cmd's own commands (echo, dir) only follow a
 * change made before cmd started, so a first cmd makes it and starts the second. The command
 * goes over in a variable filled in after the first has read its line, and so is read once.
 */
const COMMAND_VARIABLE = 'AUTHDECK_COMMAND';
const CMD_IN_UTF8 = `"chcp 65001 >nul & cmd.exe /d /v:off /s /c "!${COMMAND_VARIABLE}!""`;
const POWERSHELL_UTF8_OUTPUT = '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false';

function withUtf8Output(command: string): string {
  // `using` and `param` have to come first in a script, so such a command stays as it is.
  return /^\s*(using|param)\b/i.test(command) ? command : `${POWERSHELL_UTF8_OUTPUT}; ${command}`;
}

function powerShellExe(ctx: BuildContext): string | null {
  if (ctx.shell === 'powershell') return 'powershell.exe';
  if (ctx.shell === 'pwsh') return 'pwsh.exe';
  return null;
}

function launchStep(app: InstalledApp): OsStep {
  const winApp = expectApp(app, 'windows');
  // explorer.exe returns exit code 1 even on success, so it is started, not awaited.
  const target = winApp.kind === 'lnk' ? winApp.lnkPath : `shell:AppsFolder\\${winApp.aumid}`;
  return { kind: 'detach', cmd: 'explorer.exe', ...explorerArgs(target), purpose: `open ${winApp.entry.name}` };
}

/** explorer.exe takes a comma for the end of a path unless the path stands in quotes, which Node adds only around spaces. */
function explorerArgs(target: string): { args: string[]; verbatimArgs?: true } {
  return /[,;=]/.test(target) && !/[\s"]/.test(target) ? { args: [cmdQuotePath(target)], verbatimArgs: true } : { args: [target] };
}

/** Script file for a terminal window: cd to the folder, then the command as typed. */
export function terminalScript(command: string, cwd: string, usePowerShell: boolean): { ext: string; content: string } {
  if (usePowerShell) {
    // BOM so Windows PowerShell 5.1 reads non-ASCII text as UTF-8.
    return { ext: '.ps1', content: `﻿Set-Location -LiteralPath ${psQuote(cwd)}\r\n${command}\r\n` };
  }
  // Lines starting with @ are not echoed; the user's command is, like typing it at the prompt.
  return { ext: '.cmd', content: `@chcp 65001 >nul\r\n@cd /d ${cmdBatchQuotePath(cwd)}\r\n${command}\r\n` };
}

export const windowsActions: PlatformActions = {
  launch(app) {
    return [launchStep(app)];
  },

  focus(app, _ctx, startWaitMs) {
    const winApp = expectApp(app, 'windows');
    const request =
      winApp.kind === 'lnk'
        ? { op: 'focus' as const, exe: winApp.targetPath || null, aumid: null }
        : { op: 'focus' as const, exe: null, aumid: winApp.aumid };
    // The helper raises the app's window and reports not_found when it has none, so the check
    // that it is open is also what brings it forward.
    return [
      { kind: 'requireOpen', appName: winApp.entry.name, probe: { kind: 'helper', request, purpose: `bring ${winApp.entry.name} to the front` }, waitMs: startWaitMs },
      { kind: 'wait', ms: FOCUS_SETTLE_MS },
    ];
  },

  hotkey(modifiers, key) {
    return [{ kind: 'helper', request: { op: 'keys', modifiers: mapModifiers(modifiers, WIN_MODIFIER_VK), vk: winKeyCode(key) }, purpose: 'press the keys' }];
  },

  text(text, pressEnter) {
    const plan: Plan = [];
    if (text !== '') plan.push({ kind: 'helper', request: { op: 'text', text }, purpose: 'type the text' });
    if (pressEnter) plan.push({ kind: 'helper', request: { op: 'keys', modifiers: [], vk: VK_RETURN }, purpose: 'press Enter' });
    return plan;
  },

  terminal(command, cwd, ctx) {
    const psExe = powerShellExe(ctx);
    const script = terminalScript(command, cwd, psExe !== null);
    const scriptPath = win.join(ctx.scratchDir, `${ctx.newId()}${script.ext}`);
    // With `call` in front cmd leaves the quotes around the path; it takes them off a path that
    // comes first and has a bracket or an & in it, as a user's folder may.
    const inner = psExe ? [psExe, '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', scriptPath] : ['cmd.exe', '/k', 'call', scriptPath];
    const open: OsStep = ctx.hasTool('wt.exe')
      ? { kind: 'detach', cmd: 'wt.exe', args: ['-d', wtEscape(cwd), ...inner.map(wtEscape)], purpose: 'open Windows Terminal', cwd }
      : {
          kind: 'detach',
          cmd: 'cmd.exe',
          // Verbatim so cmd/start see exactly these quotes: start "<title>" /D "<cwd>" <program> <args>.
          args: ['/d', '/c', 'start', `"${TERMINAL_TITLE}"`, '/D', cmdQuotePath(cwd), ...inner.map(quoteIfNeeded)],
          verbatimArgs: true,
          purpose: 'open a terminal window',
          cwd,
        };
    return [{ kind: 'writeFile', path: scriptPath, content: script.content }, open];
  },

  url(url) {
    // url.dll's handler receives the rest of the command line untouched; verbatim avoids added quotes.
    return [{ kind: 'detach', cmd: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url], verbatimArgs: true, purpose: 'open the link' }];
  },

  open(target, withApp) {
    if (withApp?.platform === 'windows' && withApp.kind === 'lnk' && isExePath(withApp.targetPath)) {
      return [{ kind: 'detach', cmd: withApp.targetPath, args: [target], purpose: `open it in ${withApp.entry.name}` }];
    }
    return [{ kind: 'detach', cmd: 'explorer.exe', ...explorerArgs(target), purpose: 'open it' }];
  },

  background(command, ctx): ShellInvocation {
    const psExe = powerShellExe(ctx);
    if (psExe) {
      // Not -EncodedCommand: with it Windows PowerShell writes progress and errors as XML into the output.
      return { cmd: psExe, args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', withUtf8Output(command)] };
    }
    if (command.length > CMD_MAX_COMMAND) throw new AgentError('bad_request', `Windows takes commands of up to ${CMD_MAX_COMMAND} characters.`, 'Put it into a .cmd file and run that.');
    // Same shape Node uses for `shell: true`: /s strips exactly the outer quotes we add.
    return { cmd: 'cmd.exe', args: ['/d', '/v:on', '/s', '/c', CMD_IN_UTF8], verbatimArgs: true, env: { [COMMAND_VARIABLE]: command } };
  },
};

/** True when open-with on Windows can hand the path straight to the app's exe. */
export function windowsOpenWithIsDirect(app: InstalledApp): boolean {
  return app.platform === 'windows' && app.kind === 'lnk' && isExePath(app.targetPath);
}

function isExePath(file: string): boolean {
  return /\.exe$/i.test(file);
}

function quoteIfNeeded(arg: string): string {
  return /[\s&()^|<>;,=]/.test(arg) ? cmdQuotePath(arg) : arg;
}

/** Wraps a path for a .cmd batch file: % is doubled so cmd.exe does not expand %VAR% inside quotes. */
function cmdBatchQuotePath(value: string): string {
  return cmdQuotePath(value.replace(/%/g, '%%'));
}

/** Escapes semicolons for Windows Terminal (wt.exe treats unescaped `;` as a subcommand separator). */
function wtEscape(value: string): string {
  return value.replace(/;/g, '\\;');
}

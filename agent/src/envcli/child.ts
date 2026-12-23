/**
 * Starts the command with the set's values in its environment only, passes stdio and signals
 * through, and ends with its exit code (128 + n when a signal stopped it, as shells report).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import type { EnvPlainValue } from '../envcore/types';
import { holdBackCodeLoading, skippedWords, type LoadsCode } from './codeLoading';
import { envCore } from './core';
import { signal128 } from './failure';

/** Exit code a shell gives for a command it can't find. */
export const COMMAND_NOT_FOUND_EXIT = 127;
/** …and for one it found but can't run. */
export const COMMAND_NOT_RUNNABLE_EXIT = 126;

const DEFAULT_WIN_PATHEXT = '.COM;.EXE;.BAT;.CMD';
const BATCH_EXTENSION = /\.(cmd|bat)$/i;
const PROGRAM_EXTENSION = /\.(cmd|bat|exe|com)$/i;
/** Windows starts no program in a folder with a path longer than this. */
const WINDOWS_MAX_CWD = 258;
const WINDOWS_PATH_PREFIX = /^[A-Za-z]:|[\\/]/;
/** Commands built into cmd.exe. There's no file for them, so they can't be started directly. */
const CMD_BUILT_INS = new Set(
  ('assoc break call cd chdir cls color copy date del dir echo endlocal erase exit for ftype goto if md mkdir mklink move path pause popd ' +
    'prompt pushd rd rem ren rename rmdir set setlocal shift start time title type ver verify vol').split(' '),
);
/** Characters cmd.exe interprets specially when parsing command lines and batch %* expansion. */
const CMD_META_CHARS = /([()[\]%!^"`<>&|;, \t*?=])/g;
/** Arguments that need no quotes. cmd still splits %1 at a `=`, same as when you type it. */
const CMD_PLAIN = /^(?!=+$)[\p{L}\p{M}\p{N}_./:\\@+=~%#$'*?!`{}[\]-]+$/u;
/** Characters that chain or redirect commands, or change how the rest of the line is parsed. */
const CMD_OPERATORS = /["&|<>^]/;
/** Characters that do damage if an unbalanced quote leaves them unquoted. A `)` can close a block. */
const CMD_UNSAFE_UNQUOTED = /[&|<>^()]/;
/** Arguments that `if` or a block would read as syntax, and then run whatever comes after it. */
const CMD_KEYWORDS = new RegExp(
  [
    String.raw`\)(?:.*[\s,;=()])?(?:else|do)(?![\p{L}\p{N}_])`, // ) else, ) do
    '==',
    String.raw`(?:^|[\s,;=])(?:equ|neq|lss|leq|gtr|geq)(?:$|[\s,;=])`,
    String.raw`^[\s,;=]*(?:(?:not|/i)[\s,;=]+)*(?:exist|defined|errorlevel|cmdextversion)(?:$|[\s,;=])`,
  ].join('|'),
  'isu',
);
/** A literal `%`. The `%cd:~,%` part expands to nothing and keeps cmd from reading a variable name after it. */
const CMD_PERCENT = '%%cd:~,%';
const CMD_UNESCAPABLE = /[\r\n\0]/;
const CMD_PATH_UNESCAPABLE = /[\r\n\0"]/;
/** One argument as a batch file names it: %1, or %~1 and its relatives (%~f1), which take the quotes off. %~dp0 is the file itself. */
const BATCH_ARGUMENT = /%(~(?:\$\w+:)?[a-z]*)?[1-9]/giy;
/** `call` reads its line a second time: it expands every % again and doubles every ^. */
const BATCH_CALLS_WITH_ARGUMENTS = /\bcall\b.*%(?:\*|~?[a-z]*[1-9])/i;
const BATCH_DELAYED_EXPANSION = /\benabledelayedexpansion\b/i;
/** The longest line cmd.exe takes is 8191 characters; a little is kept for the program's own path in front. */
const CMD_MAX_LINE = 8150;
const MAX_BATCH_FILE_BYTES = 1024 * 1024;

/** Signals passed on to the child. */
const FORWARDED: NodeJS.Signals[] = ['SIGTERM', 'SIGHUP', 'SIGUSR2'];
/**
 * Signals a terminal sends to its whole foreground process group, child included. They are
 * passed on only when there is no terminal (someone signalled this process by its pid), so a
 * Ctrl-C at the keyboard reaches the child once, not twice.
 */
const FROM_TERMINAL: NodeJS.Signals[] = ['SIGINT', 'SIGQUIT'];

export interface ChildOptions {
  command: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  values: EnvPlainValue[];
  /** Names that change how programs start which the person allowed for this run (--allow). */
  allowed?: readonly string[];
  /** Which names change how programs start; the core's list unless a test gives another. */
  loadsCode?: LoadsCode;
  /** True when stdin is a terminal, so terminal signals reach the child without us. */
  hasTerminal: boolean;
  /** Where skipped names and "command not found" are said. */
  stderr: { write(text: string): unknown };
}

export type SpawnPlan =
  | { kind: 'spawn'; file: string; args: string[]; verbatimArgs: boolean }
  | { kind: 'error'; code: 'ENOENT' | 'EINVAL'; message: string };

export interface SpawnTargetDeps {
  platform?: NodeJS.Platform;
  /** Returns true when `filePath` is an existing non-directory file. */
  isFile?: (filePath: string) => boolean;
  /** The text of a batch file, '' when it can't be read. */
  readBatch?: (filePath: string) => string;
  /** Parent process environment used to locate ComSpec, separate from child set overrides. */
  hostEnv?: NodeJS.ProcessEnv;
}

/** Merges set values onto the parent's env; on Windows, replaces keys case-insensitively so no case-colliding duplicates are passed. */
export function buildChildEnv(
  baseEnv: NodeJS.ProcessEnv,
  kept: readonly EnvPlainValue[],
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  if (platform !== 'win32') {
    for (const { name, value } of kept) env[name] = value;
    return env;
  }
  const existingByUpper = new Map<string, string[]>();
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    const list = existingByUpper.get(upper);
    if (list) list.push(key);
    else existingByUpper.set(upper, [key]);
  }
  for (const { name, value } of kept) {
    const upper = name.toUpperCase();
    const matches = existingByUpper.get(upper);
    if (matches) {
      for (const oldKey of matches) delete env[oldKey];
    }
    env[name] = value;
    existingByUpper.set(upper, [name]);
  }
  return env;
}

/** Quotes a .cmd/.bat path for cmd.exe /d /e:on /v:off /s /c "...", neutralizing any `%` env expansion. */
export function escapeCmdCommand(command: string): string {
  // Double quotes keep spaces and cmd.exe operators (&, (, ), etc.) literal; splitting around `%`
  // with `^%` outside quotes prevents `%VAR%` expansion even inside quoted paths.
  return `"${command.replace(/%/g, '"^%"')}"`;
}

/**
 * Escapes one argument for a .cmd/.bat file started with cmd.exe /d /e:on /v:off /s /c.
 *
 * Batch files either forward their arguments (%*, like npm.cmd) or check them directly (%1, %~1),
 * so this escapes as little as it can. Plain words go through as typed and words with spaces get
 * normal quotes. Only arguments that could run something get carets, and they get two levels:
 * cmd.exe strips one when it parses its own command line and one when the batch file uses the
 * argument. The program at the end still receives standard MSVCRT quoting.
 *
 * With `doubleQuotes` a quote is written as "" instead of \". That keeps every operator on the line
 * inside quotes when the batch file forwards its arguments again (set ARGS=%*, or another batch file).
 *
 * A batch file that takes the quotes off (%~1) would see those carets; `batchEscaper` looks for
 * that and for what no escaping survives.
 */
export function escapeCmdArg(arg: string, doubleQuotes = CMD_UNSAFE_UNQUOTED.test(arg)): string {
  if (!CMD_OPERATORS.test(arg) && !CMD_KEYWORDS.test(arg)) {
    const kept = arg.replace(/%/g, CMD_PERCENT);
    return CMD_PLAIN.test(arg) ? kept : plainQuotes(arg);
  }
  const quote = doubleQuotes ? '""' : '\\"';
  const crtQuoted = `"${arg.replace(/(\\*)"/g, `$1$1${quote}`).replace(/(\\*)$/, '$1$1')}"`;
  return crtQuoted.replace(CMD_META_CHARS, '^$1').replace(CMD_META_CHARS, '^$1');
}

/** How a batch file uses its arguments, as far as its own text shows. */
interface BatchUse {
  /** "%1": quotes around an argument that has its own, which leaves it outside them. */
  addsQuotes: boolean;
  /** %~1 somewhere. */
  stripsQuotes: boolean;
  /** %~1 outside quotes: nothing protects the argument there. */
  stripsBare: boolean;
  callsAgain: boolean;
  delayedExpansion: boolean;
}

function batchUse(text: string): BatchUse {
  const use: BatchUse = { addsQuotes: false, stripsQuotes: false, stripsBare: false, callsAgain: false, delayedExpansion: BATCH_DELAYED_EXPANSION.test(text) };
  for (const line of text.split(/\r?\n/)) {
    use.callsAgain ||= BATCH_CALLS_WITH_ARGUMENTS.test(line);
    let inQuotes = false;
    for (let at = 0; at < line.length; at++) {
      if (line[at] === '"') inQuotes = !inQuotes;
      if (line[at] !== '%') continue;
      BATCH_ARGUMENT.lastIndex = at;
      const argument = BATCH_ARGUMENT.exec(line);
      if (!argument) continue;
      if (argument[1] === undefined) use.addsQuotes ||= inQuotes;
      else {
        use.stripsQuotes = true;
        use.stripsBare ||= !inQuotes;
      }
      at += argument[0].length - 1;
    }
  }
  return use;
}

/**
 * How to write the arguments for the batch file with this text: `escapeCmdArg`, or plain quotes
 * where the file takes them off again. Null when an argument could not arrive as typed, or part of
 * it could run as a command: such a command is not started. Only the file itself is read, not the
 * ones it starts.
 */
export function batchEscaper(text: string, args: readonly string[]): ((arg: string) => string) | null {
  const use = batchUse(text);
  if (use.callsAgain && args.some((arg) => /[%^]/.test(arg))) return null;
  if (use.delayedExpansion && args.some((arg) => arg.includes('!'))) return null;
  const isRisky = (arg: string) => CMD_OPERATORS.test(arg) || CMD_KEYWORDS.test(arg);
  if (!use.stripsQuotes || !args.some(isRisky)) {
    const doubleQuotes = args.some((arg) => CMD_UNSAFE_UNQUOTED.test(arg));
    return (arg) => escapeCmdArg(arg, doubleQuotes);
  }
  if (use.addsQuotes || use.stripsBare || args.some((arg) => arg.includes('"'))) return null;
  return (arg) => (isRisky(arg) ? plainQuotes(arg) : escapeCmdArg(arg, false));
}

const plainQuotes = (arg: string): string => `"${arg.replace(/%/g, CMD_PERCENT).replace(/(\\*)$/, '$1$1')}"`;

/**
 * Resolves a command on Windows using PATH and PATHEXT so direct executables (.exe, .com) spawn
 * without cmd.exe, and only .cmd/.bat shims run through cmd.exe with escaped arguments. Programs
 * in the current folder don't start by bare name (a repo could bring its own "git.exe", and would
 * get the values); the error says to type .\name instead.
 */
export function prepareSpawn(
  command: readonly [string, ...string[]],
  cwd: string,
  env: NodeJS.ProcessEnv,
  deps: SpawnTargetDeps = {},
): SpawnPlan {
  const [file, ...args] = command;
  const platform = deps.platform ?? process.platform;
  if (platform !== 'win32') return { kind: 'spawn', file, args, verbatimArgs: false };

  const resolved = resolveWindowsCommand(file, cwd, env, deps.isFile ?? isWindowsFile);
  if (resolved !== null && BATCH_EXTENSION.test(resolved)) {
    if (CMD_PATH_UNESCAPABLE.test(resolved) || args.some((arg) => CMD_UNESCAPABLE.test(arg))) {
      return { kind: 'error', code: 'EINVAL', message: `Could not start ${file} (arguments to .cmd/.bat files cannot contain newlines).` };
    }
    const escape = batchEscaper((deps.readBatch ?? readBatchFile)(resolved), args);
    if (!escape) {
      return { kind: 'error', code: 'EINVAL', message: `Could not start ${file}. It is a batch file, and Windows would change one of the arguments on the way to it, or run part of it.\n  Start the program behind ${file} itself.` };
    }
    const cmdLine = [escapeCmdCommand(resolved), ...args.map(escape)].join(' ');
    if (cmdLine.length > CMD_MAX_LINE) {
      return { kind: 'error', code: 'EINVAL', message: `Could not start ${file} (its arguments are longer than Windows allows for .cmd/.bat files).` };
    }
    const comspec = getEnvCaseInsensitive(deps.hostEnv ?? env, 'COMSPEC') || 'cmd.exe';
    return { kind: 'spawn', file: comspec, args: ['/d', '/e:on', '/v:off', '/s', '/c', `"${cmdLine}"`], verbatimArgs: true };
  }
  if (resolved !== null) return { kind: 'spawn', file: resolved, args, verbatimArgs: false };
  const hint = notFoundHint(file, cwd, env, deps.isFile ?? isWindowsFile);
  if (hint) return { kind: 'error', code: 'ENOENT', message: `${file}: command not found.\n  ${hint}` };
  // Passing a missing .cmd/.bat directly to spawn without a shell throws EINVAL in Node; report not found cleanly.
  if (BATCH_EXTENSION.test(file)) return { kind: 'error', code: 'ENOENT', message: `${file}: command not found.` };
  return { kind: 'spawn', file, args, verbatimArgs: false };
}

function resolveWindowsCommand(
  file: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  isFile: (filePath: string) => boolean,
): string | null {
  const pathExts = (getEnvCaseInsensitive(env, 'PATHEXT') ?? DEFAULT_WIN_PATHEXT).split(';').filter(Boolean);
  const fileExt = path.win32.extname(file).toLowerCase();
  const hasPathExt = fileExt !== '' && pathExts.some((ext) => ext.toLowerCase() === fileExt);

  if (WINDOWS_PATH_PREFIX.test(file)) {
    const base = path.win32.resolve(cwd, file);
    const extensions = hasPathExt ? ['', ...pathExts] : [...pathExts, ''];
    for (const ext of extensions) {
      const candidate = base + ext;
      if (isFile(candidate)) return candidate;
    }
    return null;
  }

  const dirs = (getEnvCaseInsensitive(env, 'PATH') ?? '')
    .split(';')
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
  // Skip extensionless files on PATH when searching by bare name so POSIX shims (like `npm`) don't shadow `npm.cmd`.
  const extensions = hasPathExt ? ['', ...pathExts] : pathExts;
  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = path.win32.resolve(cwd, dir, file + ext);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

/** What to type instead when cmd.exe would have found the command but we don't. */
function notFoundHint(file: string, cwd: string, env: NodeJS.ProcessEnv, isFile: (filePath: string) => boolean): string | null {
  if (WINDOWS_PATH_PREFIX.test(file)) return null;
  const here = `.\\${file}`;
  if (PROGRAM_EXTENSION.test(resolveWindowsCommand(here, cwd, env, isFile) ?? '')) return `${file} is in this folder. Type ${here}`;
  return CMD_BUILT_INS.has(file.toLowerCase()) ? `${file} is built into cmd. Type cmd /c ${file} …` : null;
}

function getEnvCaseInsensitive(env: NodeJS.ProcessEnv, target: string): string | undefined {
  const upper = target.toUpperCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === upper) return value;
  }
  return undefined;
}

function readBatchFile(filePath: string): string {
  try {
    if (fs.statSync(filePath).size > MAX_BATCH_FILE_BYTES) return '';
    return fs.readFileSync(filePath, 'latin1');
  } catch {
    return '';
  }
}

function isWindowsFile(filePath: string): boolean {
  try {
    return !fs.statSync(filePath).isDirectory();
  } catch {
    try {
      // App execution aliases (e.g. WindowsApps\python.exe) are reparse points that statSync can't follow.
      return !fs.lstatSync(filePath).isDirectory();
    } catch {
      return false;
    }
  }
}

export function runChild(options: ChildOptions): Promise<number> {
  const command = options.command as [string, ...string[]];
  const [file] = command;
  const { kept, skipped } = holdBackCodeLoading(options.values, options.loadsCode ?? envCore.loadsCode, new Set(options.allowed ?? []));
  for (const name of skipped) options.stderr.write(`${skippedWords(name)}\n`);
  const env = buildChildEnv(options.env, kept);
  const plan = prepareSpawn(command, options.cwd, env, { hostEnv: options.env });
  if (plan.kind === 'error') {
    options.stderr.write(`✗ ${plan.message}\n`);
    return Promise.resolve(plan.code === 'ENOENT' ? COMMAND_NOT_FOUND_EXIT : COMMAND_NOT_RUNNABLE_EXIT);
  }
  return new Promise((resolve) => {
    let settled = false;
    const handled = [...FORWARDED, ...FROM_TERMINAL];
    let child: ChildProcess;
    const done = (code: number) => {
      if (settled) return;
      settled = true;
      for (const signal of handled) process.off(signal, onSignal);
      resolve(code);
    };
    const onSpawnError = (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT' && process.platform === 'win32' && options.cwd.length > WINDOWS_MAX_CWD) {
        options.stderr.write(`✗ Could not start ${file}: the path of this folder is too long for Windows to start a program in it.\n`);
        return done(COMMAND_NOT_RUNNABLE_EXIT);
      }
      const notFound = err.code === 'ENOENT';
      options.stderr.write(`✗ ${notFound ? `${file}: command not found.` : `Could not start ${file} (${err.code ?? err.message}).`}\n`);
      done(notFound ? COMMAND_NOT_FOUND_EXIT : COMMAND_NOT_RUNNABLE_EXIT);
    };
    const onSignal = (signal: NodeJS.Signals) => {
      if (FROM_TERMINAL.includes(signal) && options.hasTerminal) return;
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    };
    try {
      child = spawn(plan.file, plan.args, {
        cwd: options.cwd,
        env,
        stdio: 'inherit',
        windowsVerbatimArguments: plan.verbatimArgs,
      });
    } catch (err) {
      onSpawnError(err as NodeJS.ErrnoException);
      return;
    }
    for (const signal of handled) process.on(signal, onSignal);
    child.on('error', onSpawnError);
    child.on('exit', (code, signal) => done(signal ? signal128(signal) : (code ?? 0)));
  });
}

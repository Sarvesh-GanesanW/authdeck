/** The real file system, macOS admin prompt and Windows user PATH behind cliPath.ts. */
import { app } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ENV_CLI_NAME } from '../../../agent/src/envSocketContract';
import type { Platform } from '../shared/state';
import { CLI_SCRIPT, CliPathCancelled, CliPathError, type CliFiles, type CliLayout, type CliSystem, type MacAdmin, type UserPathStore } from './cliPath';

const run = promisify(execFile);
const PROMPT_TIMEOUT_MS = 5 * 60_000;
const POWERSHELL_TIMEOUT_MS = 30_000;
/** osascript's exit text when the person cancels the password prompt. */
const USER_CANCELED = '(-128)';
const LINUX_DATA_DIR = 'authdeck-agent';
const UNREADABLE_TEXT_CODES = new Set(['ENOENT', 'EISDIR', 'EACCES', 'EPERM', 'ELOOP', 'ENOTDIR']);

const files: CliFiles = {
  exists: (file) => fs.existsSync(file) || isLink(file),
  readLink(file) {
    try {
      return fs.readlinkSync(file);
    } catch {
      return null;
    }
  },
  readText(file) {
    try {
      if (!fs.statSync(file).isFile()) return null;
      return fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (UNREADABLE_TEXT_CODES.has((err as NodeJS.ErrnoException).code ?? '')) return null;
      throw err;
    }
  },
  writeExecutable(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode: 0o755 });
    fs.chmodSync(file, 0o755);
  },
  symlink: (target, file) => fs.symlinkSync(target, file),
  remove: (file) => fs.rmSync(file, { force: true }),
};

function isLink(file: string): boolean {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The paths travel as osascript arguments, quoted by AppleScript itself, never pasted into the script. */
const MAC_LINK_SCRIPT = [
  'on run argv',
  'set target to item 1 of argv',
  'set linkFile to item 2 of argv',
  'set binDir to item 3 of argv',
  'do shell script "/bin/mkdir -p " & quoted form of binDir & " && /bin/ln -sfn " & quoted form of target & " " & quoted form of linkFile with prompt "AuthDeck Agent wants to put the authdeck command in " & binDir & "." with administrator privileges',
  'end run',
];
const MAC_UNLINK_SCRIPT = [
  'on run argv',
  'set linkFile to item 1 of argv',
  'do shell script "/bin/rm -f " & quoted form of linkFile with prompt "AuthDeck Agent wants to remove the authdeck command from " & linkFile & "." with administrator privileges',
  'end run',
];

async function osascript(lines: string[], args: string[]): Promise<void> {
  try {
    await run('osascript', [...lines.flatMap((line) => ['-e', line]), ...args], { timeout: PROMPT_TIMEOUT_MS });
  } catch (err) {
    const stderr = String((err as { stderr?: string }).stderr ?? '');
    if (stderr.includes(USER_CANCELED)) throw new CliPathCancelled();
    throw new CliPathError(`macOS did not allow the change: ${stderr.trim() || (err as Error).message}`, 'Try again, and enter an administrator password when asked.');
  }
}

const macAdmin: MacAdmin = {
  link: (target, file) => osascript(MAC_LINK_SCRIPT, [target, file, path.dirname(file)]),
  unlink: (file) => osascript(MAC_UNLINK_SCRIPT, [file]),
};

/**
 * Reads and writes HKCU\Environment\Path without expanding it, so entries like %USERPROFILE%\bin
 * survive. The value keeps its registry type, or gets REG_EXPAND_SZ if it's new. PowerShell prints
 * in the console's legacy code page, which has no Ł or 工, so the value is read as base64. The new
 * value goes in through an environment variable, never inside the script.
 */
const STOP_ON_ERROR = "$ErrorActionPreference = 'Stop'";
const readPathScript = (key: string): string =>
  [
    STOP_ON_ERROR,
    `$value = (Get-Item -LiteralPath '${key}').GetValue('Path', '', 'DoNotExpandEnvironmentNames')`,
    '[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes([string]$value))',
  ].join('; ');
export const writePathScript = (key: string): string =>
  [
    STOP_ON_ERROR,
    "$value = if ($null -eq $env:AUTHDECK_USER_PATH) { '' } else { $env:AUTHDECK_USER_PATH }",
    `$key = Get-Item -LiteralPath '${key}'`,
    "$kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { 'ExpandString' }",
    "if ($kind -notin 'String', 'ExpandString') { throw 'The Path value in the registry is not text.' }",
    `Set-ItemProperty -LiteralPath '${key}' -Name Path -Value $value -Type $kind`,
  ].join('; ');
/** Clearing a dummy user variable makes Windows broadcast the change, so terminals opened from now on see it. */
const BROADCAST_CHANGE = "[Environment]::SetEnvironmentVariable('AUTHDECK_PATH_CHANGED', $null, 'User')";
const USER_ENVIRONMENT = 'HKCU:\\Environment';
/** U+FFFD means a character was already lost; a NUL would cut the value short. */
const DAMAGED = /[\uFFFD\0]/;
const MANUAL_STEPS = 'You can also add the folder in Settings > System > About > Advanced system settings > Environment Variables.';

async function powershell(script: string, extraEnv: Record<string, string> = {}): Promise<string> {
  try {
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: POWERSHELL_TIMEOUT_MS,
      env: { ...process.env, ...extraEnv },
      windowsHide: true,
    });
    return stdout;
  } catch (err) {
    const stderr = String((err as { stderr?: string }).stderr ?? '').trim();
    throw new CliPathError(`Could not change your PATH: ${stderr || (err as Error).message}`, `Try again. ${MANUAL_STEPS}`);
  }
}

/** The PATH stored under a registry key. Tests pass their own key. */
export function registryPath(key: string, afterWrite: string | null): UserPathStore {
  return {
    read: async () => Buffer.from(await powershell(readPathScript(key)), 'base64').toString('utf16le'),
    write: async (value) => {
      if (DAMAGED.test(value)) {
        throw new CliPathError("Your PATH has an entry with letters AuthDeck Agent can't read, so it changed nothing.", `Repair that entry (it shows a \uFFFD), then try again. ${MANUAL_STEPS}`);
      }
      await powershell([writePathScript(key), ...(afterWrite ? [afterWrite] : [])].join('; '), { AUTHDECK_USER_PATH: value });
    },
  };
}

export const cliSystem: CliSystem = { files, admin: macAdmin, userPath: registryPath(USER_ENVIRONMENT, BROADCAST_CHANGE) };

/**
 * The packaged app keeps the bundled CLI script inside app.asar beside out/main.cjs (covered by
 * ASAR integrity validation) and the thin OS launchers in resources/cli. Null under `npm start`:
 * the wrappers find the runtime relative to an installed app, so a link made from a development
 * build would break.
 */
export function cliLayout(platform: Platform): CliLayout | null {
  if (!app.isPackaged) return null;
  const home = os.homedir();
  const dataHome = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  return {
    platform,
    name: ENV_CLI_NAME,
    scriptFile: path.join(__dirname, CLI_SCRIPT),
    cliDir: path.join(process.resourcesPath, 'cli'),
    home,
    executable: process.env.APPIMAGE || process.execPath,
    appImage: !!process.env.APPIMAGE,
    dataDir: path.join(dataHome, LINUX_DATA_DIR),
    envPath: process.env.PATH ?? '',
  };
}

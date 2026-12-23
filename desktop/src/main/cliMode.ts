/**
 * AuthDeck Agent's CLI mode: `AuthDeck Agent --authdeck-cli -- <args>`, what the authdeck
 * launchers run (cliPath.ts). It runs the command bundled inside app.asar (verified by Electron's
 * ASAR integrity validation) and nothing else: no path or script comes from the arguments, so the
 * app can't be used to run other code under its name and with the permissions the person gave it.
 * No window, no tray, no agent server, and no single-instance lock, so it works beside the running
 * agent.
 */
import { app } from 'electron';
import path from 'node:path';
import type { Writable } from 'node:stream';
import { CLI_SCRIPT } from './cliPath';

/** What the bundled command's module gives: its exit code once done (agent/src/envcli/main.ts). */
interface BundledCli {
  finished: Promise<number>;
}

/** Runs the bundled command with `args`, then quits with its exit code once its output is written. */
export async function runCliMode(args: string[]): Promise<void> {
  // A command line tool: no dock icon, and no GPU process for a program that draws nothing.
  app.dock?.hide();
  app.disableHardwareAcceleration();
  // Kept beside out/main.cjs inside app.asar so ASAR integrity covers it; a computed path also
  // stops esbuild from inlining the CLI bundle into out/main.cjs during GUI startup.
  const script = path.join(__dirname, CLI_SCRIPT);
  // The command reads its arguments the way Node passes them: after the runtime and the script.
  process.argv = [process.execPath, script, ...args];
  let code: number;
  const ignoreBrokenPipe = (err: NodeJS.ErrnoException): void => {
    if (err.code !== 'EPIPE') throw err;
  };
  process.stdout.on('error', ignoreBrokenPipe);
  process.stderr.on('error', ignoreBrokenPipe);
  try {
    code = await (require(script) as BundledCli).finished;
  } catch (err) {
    process.stderr.write(`✗ AuthDeck Agent couldn't run its authdeck command: ${(err as Error).message}\n  Reinstall AuthDeck Agent.\n`);
    code = 1;
  } finally {
    process.stdout.off('error', ignoreBrokenPipe);
    process.stderr.off('error', ignoreBrokenPipe);
  }
  await Promise.all([flushed(process.stdout), flushed(process.stderr)]);
  app.exit(code);
}

/** Resolves once everything written to `stream` so far has gone out: app.exit doesn't wait for pipes. */
export function flushed(stream: Writable): Promise<void> {
  if (stream.destroyed || stream.writableEnded || !stream.writable || stream.errored) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const onError = (): void => finish(false);
    const onClose = (): void => finish(false);
    const finish = (cleanSuccess: boolean): void => {
      if (settled) return;
      settled = true;
      stream.off('close', onClose);
      if (cleanSuccess) {
        stream.off('error', onError);
      } else {
        // Node may emit 'error' on nextTick after calling the write callback with an error.
        setImmediate(() => stream.off('error', onError)).unref();
      }
      resolve();
    };
    stream.on('error', onError);
    stream.once('close', onClose);
    try {
      stream.write('', (err) => finish(!err));
    } catch {
      finish(false);
    }
  });
}

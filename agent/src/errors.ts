import type { ErrorCode, ProtocolError } from './protocol';
import { sendableError } from './resultLimits';

/** The macOS privacy setting that refused an action. */
export type MacPermission = 'accessibility' | 'automation';

/** An error that is shown to the tablet user as-is: one plain sentence plus an optional fix. */
export class AgentError extends Error {
  readonly code: ErrorCode;
  readonly hint?: string;
  /** Not sent to the tablet; lets the desktop app name the setting to turn on. */
  readonly permission?: MacPermission;
  /** The same request may be asked again after this long. */
  readonly retryAfterMs?: number;

  constructor(code: ErrorCode, message: string, hint?: string, permission?: MacPermission, retryAfterMs?: number) {
    super(message);
    this.name = 'AgentError';
    this.code = code;
    this.hint = hint;
    this.permission = permission;
    this.retryAfterMs = retryAfterMs;
  }

  toProtocol(): ProtocolError {
    // A message can quote a path or a command's output: never more than the app takes.
    return sendableError({
      code: this.code,
      message: this.message,
      ...(this.hint ? { hint: this.hint } : {}),
      ...(this.retryAfterMs !== undefined ? { retryAfterMs: this.retryAfterMs } : {}),
    });
  }
}

/**
 * An error whose words are safe to show on a website: the agent's own fixed sentences, which never
 * quote a path, a command or an app of this computer.
 */
export class PlainError extends AgentError {}

/** What a website reads when a key failed. The full reason is in the agent's own list. */
const WEBSITE_WORDS: Partial<Record<ErrorCode, string>> = {
  not_found: 'Something this key needs is not on the computer anymore.',
  permission: 'The computer does not allow this key yet.',
  missing_tool: 'A program this key needs is not installed on the computer.',
  unsupported: 'This computer cannot do what the key asks for.',
  timeout: 'This took too long and was stopped.',
};

/** The error as a website may read it: a command or a path in the real one stays on the computer. */
export function toWebsiteError(err: unknown): ProtocolError {
  if (err instanceof PlainError) return err.toProtocol();
  const code = err instanceof AgentError ? err.code : 'failed';
  return { code, message: WEBSITE_WORDS[code] ?? 'This did not work on the computer.', hint: 'AuthDeck Agent on the computer shows the reason under Activity.' };
}

export function badRequest(message: string): AgentError {
  return new AgentError('bad_request', message);
}

export function rateLimited(message: string, retryAfterMs?: number): AgentError {
  return new AgentError('rate_limited', message, undefined, undefined, retryAfterMs);
}

/** A key aimed at an app that isn't running: the agent never starts it, and says so on the key. */
export function appNotOpen(appName: string, waitedMs: number): AgentError {
  const hint =
    waitedMs > 0
      ? `It didn't start within ${Math.round(waitedMs / 1000)} seconds. Give the step that opens it a longer delay, or open it first.`
      : `Open ${appName} first, then press the key again.`;
  return new AgentError('not_found', `${appName} isn't open.`, hint);
}

/**
 * Converts anything thrown into the wire error shape. An unexpected error's message can name
 * files on this computer, so it stays in the agent's log and the device gets a generic sentence.
 */
export function toProtocolError(err: unknown): ProtocolError {
  if (err instanceof AgentError) return err.toProtocol();
  return { code: 'failed', message: 'Something went wrong on the computer.', hint: 'The AuthDeck agent\'s log on the computer has the details.' };
}

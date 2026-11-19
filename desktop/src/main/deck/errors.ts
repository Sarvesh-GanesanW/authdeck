import { deckBridgeErrorMessage, type DeckBridgeErrorCode } from '../../shared/deckBridge.ts';

/** What every deck handler throws: the code survives IPC inside the message (deckBridgeErrorCode). */
export class DeckError extends Error {
  readonly code: DeckBridgeErrorCode;

  constructor(code: DeckBridgeErrorCode, detail: string, options?: { cause?: unknown }) {
    super(deckBridgeErrorMessage({ code, message: detail }), options);
    this.name = 'DeckError';
    this.code = code;
  }
}

/**
 * Turns a failure of the computer's storage into a 'storage-failed' DeckError. The message says
 * what was being done and the system's reason (a path or errno, never a value), and what to try.
 */
export function storageFailed(doing: string, err: unknown): DeckError {
  if (err instanceof DeckError) return err;
  const reason = err instanceof Error ? err.message : String(err);
  return new DeckError('storage-failed', `Could not ${doing}: ${reason}. Check that your disk has space and try again.`, { cause: err });
}

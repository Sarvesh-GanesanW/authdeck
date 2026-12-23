/// <reference types="node" />
/**
 * A stand-in for the computer deck's bridge (src/platform/deckBridge.ts) as AuthDeck Agent's main
 * process serves it, in memory: it checks names, paths and sizes as the contract says, withholds
 * locked secrets while app lock is on, refuses all but the link key without a keyring, hands a
 * pairing ticket only once armed (as when a person asked to pair), and errors
 * the way the main process does (`[deck:<code>] ...`). Tests set `lockState` and `confirmAnswers`
 * and read `confirmCalls` and `attention`.
 */
import {
  type DeckAttention,
  type DeckBridge,
  type DeckBridgeErrorCode,
  type DeckLockResult,
  type DeckLockState,
  type DeckPairingTicket,
  type DeckSecretProtection,
  DECK_BRIDGE_VERSION,
  MAX_DECK_SECRET_BYTES,
  MAX_DECK_WRITE_BYTES,
  UNLOCKED_DECK_SECRETS,
  deckBridgeErrorMessage,
  deckClipboardSecretProblem,
  deckFilePathProblem,
  isDeckSecretName,
  isLockedDeckSecret,
} from '../../src/platform/deckBridge';

const fail = (code: DeckBridgeErrorCode, message: string): never => {
  throw new Error(deckBridgeErrorMessage({ code, message }));
};

export class FakeDeckBridge implements DeckBridge {
  readonly version = DECK_BRIDGE_VERSION;
  readonly platform = 'macos' as const;
  readonly computerName = 'Studio Mac';

  protection: DeckSecretProtection = 'keychain';
  readonly secretValues = new Map<string, string>();
  readonly fileTexts = new Map<string, string>();
  /** Every write as it reached the bridge: path, bytes and whether it appended. */
  readonly writes: { path: string; bytes: number; append: boolean }[] = [];
  lockState: DeckLockState = { touchId: true, passcodeSet: false, enabled: false, unlocked: false, passcodeBlockedUntil: null };
  confirmAnswers: DeckLockResult[] = [];
  readonly confirmCalls: { reason: string; passcode?: string }[] = [];
  readonly attention: DeckAttention[] = [];
  /** Codes copied through the bridge, with when the main process would clear them. */
  readonly copied: { text: string; clearAfterMs: number }[] = [];
  readonly protectCalls: boolean[] = [];
  protectContentWorks = true;

  /** The main process found its sealed storage damaged: every secret and file call fails. */
  storageDamaged = false;

  private checkSecret(name: string): void {
    if (this.storageDamaged) fail('storage-damaged', 'The sealed record could not be opened.');
    if (!isDeckSecretName(name)) fail('bad-name', 'That secret name is not allowed.');
    if (this.protection === 'none' && !UNLOCKED_DECK_SECRETS.includes(name)) fail('no-keyring', 'This computer has no keyring.');
    if (this.lockState.enabled && !this.lockState.unlocked && isLockedDeckSecret(name)) fail('locked', 'The deck is locked.');
  }

  private checkPath(path: string, allowRoot = false): void {
    if (this.storageDamaged) fail('storage-damaged', 'The deck folder could not be read.');
    const problem = deckFilePathProblem(path, { allowRoot });
    if (problem) fail('bad-path', problem);
  }

  /** What pairingTicket hands over once armed; null answers 'agent-not-running'. */
  ticket: DeckPairingTicket | null = null;
  /** Whether a person asked to pair: one ticket per arming, as the main process does. */
  armed = false;
  /** Answers askToPairAgain gives in turn (the native dialog); Cancel once they run out. */
  pairAgainAnswers: boolean[] = [];
  pairAgainCalls = 0;
  pairingDoneCalls = 0;
  /** Every pairingTicket call, armed or not. */
  ticketCalls = 0;

  readonly agent = {
    address: async () => fail('agent-not-running', 'Not in these tests.'),
    pairingTicket: async (): Promise<DeckPairingTicket> => {
      this.ticketCalls++;
      if (!this.armed) return fail('not-armed', 'No one asked to pair the deck.');
      this.armed = false;
      return this.ticket ?? fail('agent-not-running', 'Not in these tests.');
    },
    askToPairAgain: async () => {
      this.pairAgainCalls++;
      const confirmed = this.pairAgainAnswers.shift() ?? false;
      if (confirmed) this.armed = true;
      return confirmed;
    },
    pairingDone: async () => {
      this.pairingDoneCalls++;
    },
  };

  readonly secrets = {
    protection: async () => this.protection,
    get: async (name: string) => {
      this.checkSecret(name);
      return this.secretValues.get(name) ?? null;
    },
    set: async (name: string, value: string) => {
      this.checkSecret(name);
      if (Buffer.byteLength(value) > MAX_DECK_SECRET_BYTES) fail('too-large', 'That secret is too large.');
      this.secretValues.set(name, value);
    },
    delete: async (name: string) => {
      this.checkSecret(name);
      this.secretValues.delete(name);
    },
  };

  readonly files = {
    readText: async (path: string) => {
      this.checkPath(path);
      return this.fileTexts.get(path) ?? null;
    },
    writeText: async (path: string, text: string, options?: { append?: boolean }) => {
      this.checkPath(path);
      const bytes = Buffer.byteLength(text);
      if (bytes > MAX_DECK_WRITE_BYTES) fail('too-large', 'One write is too large.');
      const append = options?.append === true;
      this.writes.push({ path, bytes, append });
      this.fileTexts.set(path, append ? (this.fileTexts.get(path) ?? '') + text : text);
    },
    list: async (folder: string) => {
      this.checkPath(folder, true);
      const prefix = folder === '' ? '' : `${folder}/`;
      return [...this.fileTexts.keys()].filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/')).map((p) => p.slice(prefix.length));
    },
    remove: async (path: string) => {
      this.checkPath(path);
      this.fileTexts.delete(path);
    },
    removeFolder: async (folder: string) => {
      this.checkPath(folder);
      for (const path of [...this.fileTexts.keys()]) if (path.startsWith(`${folder}/`)) this.fileTexts.delete(path);
    },
  };

  readonly lock = {
    state: async () => ({ ...this.lockState }),
    confirm: async (input: { reason: string; passcode?: string }): Promise<DeckLockResult> => {
      this.confirmCalls.push(input);
      const answer = this.confirmAnswers.shift() ?? { ok: true };
      if (answer.ok) this.lockState.unlocked = true;
      return answer;
    },
    setPasscode: async (): Promise<DeckLockResult> => ({ ok: true }),
    setEnabled: async (enabled: boolean): Promise<DeckLockResult> => {
      this.lockState.enabled = enabled;
      return { ok: true };
    },
    relock: async () => {
      this.lockState.unlocked = false;
    },
    onRelocked: () => () => undefined,
  };

  readonly window = {
    requestAttention: async (attention: DeckAttention) => {
      this.attention.push(attention);
    },
    protectContent: async (on: boolean) => {
      this.protectCalls.push(on);
      return this.protectContentWorks;
    },
    isVisible: async () => true,
    onVisibilityChanged: () => () => undefined,
  };

  /** Answers askToReset gives in turn (the system dialog); Cancel once they run out. */
  resetAnswers: boolean[] = [];
  resetCalls = 0;

  readonly deck = {
    askToReset: async () => {
      this.resetCalls++;
      return this.resetAnswers.shift() ?? false;
    },
  };

  readonly clipboard = {
    writeSecret: async (text: string, clearAfterMs: number) => {
      const problem = deckClipboardSecretProblem(text, clearAfterMs);
      if (problem) fail('bad-value', problem);
      this.copied.push({ text, clearAfterMs });
    },
  };
}

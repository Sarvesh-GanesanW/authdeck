import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import type { DeckAgentAddress, DeckLockResult, DeckLockState, DeckPairingTicket, DeckSecretProtection } from '../../shared/deckBridge.ts';
import { DECK_IPC, DECK_REQUEST_CHANNELS, type DeckIpcChannel } from '../../shared/deckIpc.ts';

/** What answers each bridge method in the main process. Arguments arrive unchecked from the page. */
export interface DeckHandlers {
  isFromDeck(event: IpcMainInvokeEvent): boolean;
  /** Throws the 'resetting' refusal while a reset the deck page asked for runs (DeckPageResetGate). */
  resetGate: { check(): void };
  agent: {
    address(): DeckAgentAddress;
    pairingTicket(): DeckPairingTicket;
    pairingDone(): void;
    askToPairAgain(): Promise<boolean>;
  };
  secrets: {
    protection(): Promise<DeckSecretProtection>;
    get(name: unknown): Promise<string | null>;
    set(name: unknown, value: unknown): Promise<void>;
    delete(name: unknown): Promise<void>;
  };
  files: {
    readText(path: unknown): Promise<string | null>;
    writeText(path: unknown, text: unknown, options: unknown): Promise<void>;
    list(folder: unknown): Promise<string[]>;
    remove(path: unknown): Promise<void>;
    removeFolder(folder: unknown): Promise<void>;
  };
  lock: {
    state(): Promise<DeckLockState>;
    confirm(input: unknown): Promise<DeckLockResult>;
    setPasscode(input: unknown): Promise<DeckLockResult>;
    setEnabled(enabled: unknown): Promise<DeckLockResult>;
    relock(): void;
  };
  window: {
    requestAttention(attention: unknown): void;
    protectContent(on: unknown): boolean;
    isVisible(): boolean;
  };
  clipboard: {
    writeSecret(text: unknown, clearAfterMs: unknown): Promise<void>;
  };
  deck: {
    askToReset(): Promise<boolean>;
  };
}

type Answer = (...args: unknown[]) => unknown;
type RequestChannel = Exclude<DeckIpcChannel, `deck:event.${string}`>;

/** One answer per request channel; the compiler checks none is missing. */
function answers(handlers: DeckHandlers): Record<RequestChannel, Answer> {
  const { agent, secrets, files, lock, window, clipboard, deck } = handlers;
  return {
    [DECK_IPC.agentAddress]: () => agent.address(),
    [DECK_IPC.agentPairingTicket]: () => agent.pairingTicket(),
    [DECK_IPC.agentPairingDone]: () => agent.pairingDone(),
    [DECK_IPC.agentAskToPairAgain]: () => agent.askToPairAgain(),
    [DECK_IPC.secretsProtection]: () => secrets.protection(),
    [DECK_IPC.secretsGet]: (name) => secrets.get(name),
    [DECK_IPC.secretsSet]: (name, value) => secrets.set(name, value),
    [DECK_IPC.secretsDelete]: (name) => secrets.delete(name),
    [DECK_IPC.filesReadText]: (path) => files.readText(path),
    [DECK_IPC.filesWriteText]: (path, text, options) => files.writeText(path, text, options),
    [DECK_IPC.filesList]: (folder) => files.list(folder),
    [DECK_IPC.filesRemove]: (path) => files.remove(path),
    [DECK_IPC.filesRemoveFolder]: (folder) => files.removeFolder(folder),
    [DECK_IPC.lockState]: () => lock.state(),
    [DECK_IPC.lockConfirm]: (input) => lock.confirm(input),
    [DECK_IPC.lockSetPasscode]: (input) => lock.setPasscode(input),
    [DECK_IPC.lockSetEnabled]: (enabled) => lock.setEnabled(enabled),
    [DECK_IPC.lockRelock]: () => lock.relock(),
    [DECK_IPC.windowRequestAttention]: (attention) => window.requestAttention(attention),
    [DECK_IPC.windowProtectContent]: (on) => window.protectContent(on),
    [DECK_IPC.windowIsVisible]: () => window.isVisible(),
    [DECK_IPC.clipboardWriteSecret]: (text, clearAfterMs) => clipboard.writeSecret(text, clearAfterMs),
    [DECK_IPC.deckAskToReset]: () => deck.askToReset(),
  };
}

/**
 * Answers every deck request channel, and only for the deck page itself (isFromDeck: the deck
 * window's top frame on the deck origin). Anything else gets a refusal without a hint of state.
 * While a reset from the deck page runs, the deck page itself is refused too ('resetting').
 */
export function registerDeckIpc(ipcMain: Pick<IpcMain, 'handle'>, handlers: DeckHandlers): void {
  const table = answers(handlers);
  for (const channel of DECK_REQUEST_CHANNELS) {
    const answer = table[channel as RequestChannel];
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      if (!handlers.isFromDeck(event)) throw new Error('Only the AuthDeck deck window may use this.');
      handlers.resetGate.check();
      return answer(...args);
    });
  }
}

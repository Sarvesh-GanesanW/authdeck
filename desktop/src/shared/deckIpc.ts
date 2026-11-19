/**
 * IPC channels between the computer deck's preload script (src/preload/deckPreload.ts) and the
 * main process (src/main/deck/*). One channel per bridge method in deckBridge.ts; the preload
 * maps each method to `ipcRenderer.invoke(channel, ...args)` and nothing else. The main process
 * answers only when the sender is the deck window's own webContents and its frame URL is the
 * deck origin (isDeckSender), so the agent window or any other frame can't use them.
 */
import { COMPUTER_DECK_ORIGIN } from '../../../agent/src/protocol.ts';
import type { DeckBridge } from './deckBridge.ts';

export const DECK_IPC = {
  agentAddress: 'deck:agent.address',
  agentPairingTicket: 'deck:agent.pairingTicket',
  agentPairingDone: 'deck:agent.pairingDone',
  agentAskToPairAgain: 'deck:agent.askToPairAgain',
  secretsProtection: 'deck:secrets.protection',
  secretsGet: 'deck:secrets.get',
  secretsSet: 'deck:secrets.set',
  secretsDelete: 'deck:secrets.delete',
  filesReadText: 'deck:files.readText',
  filesWriteText: 'deck:files.writeText',
  filesList: 'deck:files.list',
  filesRemove: 'deck:files.remove',
  filesRemoveFolder: 'deck:files.removeFolder',
  lockState: 'deck:lock.state',
  lockConfirm: 'deck:lock.confirm',
  lockSetPasscode: 'deck:lock.setPasscode',
  lockSetEnabled: 'deck:lock.setEnabled',
  lockRelock: 'deck:lock.relock',
  windowRequestAttention: 'deck:window.requestAttention',
  windowProtectContent: 'deck:window.protectContent',
  windowIsVisible: 'deck:window.isVisible',
  clipboardWriteSecret: 'deck:clipboard.writeSecret',
  deckAskToReset: 'deck:deck.askToReset',
  /** Main to deck: the main process relocked (computer locked or slept). */
  lockRelocked: 'deck:event.relocked',
  /** Main to deck: the deck window was shown or hidden. */
  windowVisibility: 'deck:event.visibility',
} as const satisfies Record<string, `deck:${string}`>;

export type DeckIpcChannel = (typeof DECK_IPC)[keyof typeof DECK_IPC];

/** The request channels, which ipcMain.handle answers; the rest are events the main process sends. */
export const DECK_REQUEST_CHANNELS: readonly DeckIpcChannel[] = Object.values(DECK_IPC).filter((channel) => !channel.startsWith('deck:event.'));

/** True when an IPC message comes from the deck page itself: its top frame, on the deck origin. */
export function isDeckSender(frameUrl: string | undefined, isTopFrame: boolean): boolean {
  if (!isTopFrame || frameUrl === undefined) return false;
  try {
    const url = new URL(frameUrl);
    return `${url.protocol}//${url.host}` === COMPUTER_DECK_ORIGIN;
  } catch {
    return false;
  }
}

type DeckArea = 'agent' | 'secrets' | 'files' | 'lock' | 'window' | 'clipboard' | 'deck';
/** `area.method` for every bridge method that is a request (subscriptions start with `on`). */
type BridgeRequestName = { [Area in DeckArea]: `${Area}.${Exclude<keyof DeckBridge[Area] & string, `on${string}`>}` }[DeckArea];
type ChannelRequestName<Channel> = Channel extends `deck:event.${string}` ? never : Channel extends `deck:${infer Name}` ? Name : never;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/** Fails to compile when a bridge method has no channel, or a channel names no bridge method. */
export const EVERY_REQUEST_HAS_A_CHANNEL: Same<BridgeRequestName, ChannelRequestName<DeckIpcChannel>> = true;

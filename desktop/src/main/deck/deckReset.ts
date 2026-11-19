import fs from 'node:fs/promises';
import type { DeviceForm } from '../../../../agent/src/protocol.ts';
import { isComputerDeck } from '../../shared/state.ts';

/** The confirmation shown before a reset (a native dialog in the app, a stub in tests). */
export const RESET_DECK_CONFIRMATION = {
  message: 'Reset the deck?',
  detail: 'Its 2FA vault, env set keys and settings on this computer are forgotten. Restore 2FA with your recovery phrase afterwards.',
  buttons: ['Reset', 'Cancel'],
  resetButton: 0,
  /** Cancel is the default and what Escape picks. */
  cancelButton: 1,
} as const;

/** What a reset does, in the order it does it; ComputerDeck passes the real steps. */
export interface DeckResetSteps {
  /** True once the person chose Reset. */
  confirm(): Promise<boolean>;
  /** Throws, before anything changes, when the deck can't be unpaired now (the agent isn't running). */
  checkCanUnpair(): void;
  /** Closes the deck window, so its page can't write while its storage goes. */
  closeWindow(): void;
  /** `<home>/deck`: the sealed record (secrets and lock), a leftover lock.bin, and files/. */
  deckDir: string;
  /** Clears the deck window's browser storage (the persist:computer-deck partition). */
  clearBrowserStorage(): Promise<void>;
  /** Drops what the main process holds in memory of the old storage, so the next read starts empty. */
  reopenStorage(): void;
  /** Unpairs every device paired as the computer deck. */
  unpairDeck(): void;
}

/**
 * Resets the computer deck so a damaged store can't leave it stuck: on the person's go-ahead it
 * forgets the deck's storage, then unpairs it, so the next Open Deck pairs it fresh. Storage goes
 * first: if that fails, the deck stays paired and its row (with Reset deck) stays to try again.
 * Resolves false when the person cancelled, having changed nothing.
 */
export async function resetDeck(steps: DeckResetSteps): Promise<boolean> {
  steps.checkCanUnpair();
  if (!(await steps.confirm())) return false;
  steps.closeWindow();
  await fs.rm(steps.deckDir, { recursive: true, force: true });
  await steps.clearBrowserStorage();
  steps.reopenStorage();
  steps.unpairDeck();
  return true;
}

/** The part of the running agent unpairing needs. */
export interface UnpairingAgent {
  revokeDevice(deviceId: string): boolean;
}

/** The running agent, or why the deck can't be unpaired without it. */
export function agentForUnpairing<A extends UnpairingAgent>(agent: A | null): A {
  if (!agent) throw new Error("AuthDeck Agent is not running, so the deck can't be unpaired. Start the agent, then reset the deck again.");
  return agent;
}

/** Unpairs every device paired as the computer deck; phones and tablets stay. */
export function unpairComputerDecks(agent: UnpairingAgent, devices: readonly { deviceId: string; form?: DeviceForm }[]): void {
  for (const device of devices.filter(isComputerDeck)) agent.revokeDevice(device.deviceId);
}

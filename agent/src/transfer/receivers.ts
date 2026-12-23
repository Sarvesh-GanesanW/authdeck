/**
 * Which paired devices "Send to phone" offers files to: the one rule the desktop window, its tray
 * and `authdeck send` share. Types only from elsewhere, so the desktop's tests load it as is.
 */
import type { DeviceForm } from '../protocol';

/** A device seen within this long still counts as able to receive while it is offline: the offer waits for it. */
export const RECENTLY_SEEN_MS = 14 * 24 * 60 * 60 * 1000;

export interface ReceiverCandidate {
  deviceId: string;
  deviceName: string;
  form?: DeviceForm;
  /** Paired over the encrypted link; older pairings must pair again before they connect. */
  canConnect: boolean;
  connected: boolean;
  /** ISO time, as agent.json keeps it. */
  lastSeenAt: string;
}

/**
 * True for a phone or tablet that can take a file now or soon: paired over the encrypted link, not
 * the deck on this computer, and connected or seen recently.
 */
export function canReceiveFiles(device: ReceiverCandidate, now: number): boolean {
  if (!device.canConnect || device.form === 'computer') return false;
  if (device.connected) return true;
  const seenAt = Date.parse(device.lastSeenAt);
  return Number.isFinite(seenAt) && now - seenAt <= RECENTLY_SEEN_MS;
}

/** The devices files can go to, connected ones first, then by name. */
export function receivingDevices<T extends ReceiverCandidate>(devices: readonly T[], now: number): T[] {
  return devices
    .filter((device) => canReceiveFiles(device, now))
    .sort((a, b) => Number(b.connected) - Number(a.connected) || a.deviceName.localeCompare(b.deviceName));
}

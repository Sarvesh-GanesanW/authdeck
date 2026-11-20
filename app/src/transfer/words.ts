/**
 * How file transfers read on screen: sizes, speeds, time left, and each failure in plain words.
 * Pure. The person never sees the protocol's own terms (tokens, chunks, pins).
 */
import type { PausedEvent, TransferDirection, TransferErrorCode } from '../../modules/authdeck-transfer';
import { THIS_DEVICE, THIS_DEVICE_START } from '../platform/deviceNoun';

const UNITS = ['KB', 'MB', 'GB', 'TB'] as const;
const STEP = 1000;

/** "512 bytes", "4.2 MB", "120 MB", "1.3 GB": decimal units, as phones and Finder show them. */
export function sizeWords(bytes: number): string {
  if (bytes < STEP) return bytes === 1 ? '1 byte' : `${Math.max(0, Math.round(bytes))} bytes`;
  let value = bytes / STEP;
  let unit = 0;
  while (value >= STEP && unit < UNITS.length - 1) {
    value /= STEP;
    unit++;
  }
  const shown = value < 10 ? value.toFixed(1).replace(/\.0$/, '') : String(Math.round(value));
  return `${shown} ${UNITS[unit]}`;
}

/** "12.4 MB/s"; null while nothing is moving. */
export function speedWords(bytesPerSecond: number): string | null {
  if (!(bytesPerSecond > 0)) return null;
  return `${sizeWords(bytesPerSecond)}/s`;
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;

/** "8 s left", "3 min left", "1 h 20 min left"; null when the speed doesn't say. */
export function timeLeftWords(bytesLeft: number, bytesPerSecond: number): string | null {
  if (!(bytesPerSecond > 0) || bytesLeft <= 0) return null;
  const seconds = Math.ceil(bytesLeft / bytesPerSecond);
  if (seconds < MINUTE) return `${seconds} s left`;
  if (seconds < HOUR) return `${Math.ceil(seconds / MINUTE)} min left`;
  const hours = Math.floor(seconds / HOUR);
  const minutes = Math.round((seconds - hours * HOUR) / MINUTE);
  return minutes > 0 ? `${hours} h ${minutes} min left` : `${hours} h left`;
}

/** A transfer's direction from the phone's side. */
export function directionWords(direction: TransferDirection, computerName: string): string {
  return direction === 'upload' ? `To ${computerName}` : `From ${computerName}`;
}

/** The computer has no room for an offered file (file.offer answered `insufficient_space`). */
export function noRoomOnComputer(computerName: string, fileName: string, needed: number, free: number): { title: string; detail: string } {
  return {
    title: `${computerName} doesn't have room for ${fileName}`,
    detail: `It needs ${sizeWords(needed)} free and has ${sizeWords(free)}. Free up space on ${computerName}, then send it again.`,
  };
}

/** Several offers in one go found no room. */
export function noRoomForSeveral(computerName: string, count: number, needed: number, free: number): { title: string; detail: string } {
  return {
    title: `${computerName} doesn't have room for ${count} of the files`,
    detail: `They need ${sizeWords(needed)} free and it has ${sizeWords(free)}. Free up space on ${computerName}, then send them again.`,
  };
}

/** A download didn't fit on this phone (native's space check, or the disk filled while writing). */
export function noRoomOnPhone(fileName: string, needed: number): { title: string; detail: string } {
  return {
    title: `${fileName} didn't fit on ${THIS_DEVICE}`,
    detail: `It needs ${sizeWords(needed)} free, counting the other files still arriving. Free up space, then try again.`,
  };
}

/** Why a transfer is paused, as native reports it; unknown after a restart. */
export type PauseReason = PausedEvent['reason'];

/** A paused row's label, and a longer note when the person should know why or what to do. */
export interface PauseWords {
  label: string;
  note: string | null;
}

/**
 * A pause in the person's words. `platform` is `Platform.OS`: only Android has a setting that
 * keeps the system from pausing a transfer, so only Android names it.
 */
export function pauseWords(reason: PauseReason | undefined, platform: string): PauseWords {
  switch (reason) {
    case undefined:
    case 'person':
      return { label: 'Paused', note: null };
    case 'network':
      return { label: 'Waiting for the network', note: 'It continues by itself when the connection is back.' };
    case 'background-limit': {
      const why = `${THIS_DEVICE_START}'s system paused it. It continues when the system allows.`;
      const fix = "To keep it going, set AuthDeck's battery use to \"No restrictions\" in the phone's app settings.";
      return { label: 'Paused by the system', note: platform === 'android' ? `${why} ${fix}` : why };
    }
  }
}

/** What went wrong, and whether trying again can help. */
export interface FailureWords {
  message: string;
  canRetry: boolean;
}

/** A native failure code in the person's words. */
export function failureWords(code: TransferErrorCode, direction: TransferDirection, computerName: string): FailureWords {
  const sending = direction === 'upload';
  switch (code) {
    case 'pin_mismatch':
      return { message: `${computerName}'s identity changed, so nothing was sent. Pair ${computerName} again, then try again.`, canRetry: false };
    case 'not_allowed':
      return { message: `${computerName} turned this transfer down. If ${THIS_DEVICE} was unpaired there, pair it again.`, canRetry: false };
    case 'unreachable':
      return { message: `Couldn't reach ${computerName}. Check that both are on the same network and AuthDeck Agent is running.`, canRetry: true };
    case 'too_many_retries':
      return { message: `The connection to ${computerName} kept dropping.`, canRetry: true };
    case 'insufficient_space':
    case 'disk_full':
      return sending
        ? { message: `${computerName} ran out of room. Free up space there, then try again.`, canRetry: true }
        : { message: `${THIS_DEVICE_START} ran out of room. Free up space, then try again.`, canRetry: true };
    case 'source_unreadable':
      return { message: `${THIS_DEVICE_START} can't read the file any more. Pick it again.`, canRetry: false };
    case 'source_changed':
      return sending
        ? { message: `The file changed on ${THIS_DEVICE} while it was being sent. Send it again.`, canRetry: false }
        : { message: `The file changed or moved on ${computerName}. Send it again from there.`, canRetry: false };
    case 'transfer_unknown':
    case 'unknown_transfer':
      return { message: `${computerName} no longer has this transfer. ${sending ? 'Send the file again.' : 'Send it again from there.'}`, canRetry: false };
    case 'chunk_mismatch':
      return { message: 'The file arrived damaged.', canRetry: true };
    case 'bad_input':
    case 'internal':
      return { message: 'AuthDeck hit a problem moving this file.', canRetry: true };
  }
}

/** A transfer the computer forgot (cancelled there, or ended after a long pause). */
export function goneWords(direction: TransferDirection, computerName: string): FailureWords {
  return failureWords('transfer_unknown', direction, computerName);
}

/** Control, format (bidi overrides, zero-width marks) and line or paragraph separator characters. */
const UNSAFE_NAME_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * A file name as the phone shows and uses it: control, bidi and other format characters and
 * line breaks removed, so "invoice‮gpj.exe" can't pass for a picture on screen. Every name
 * from a computer, another app or native goes through this before it is shown or compared.
 */
export function cleanFileName(name: string): string {
  return name.replace(UNSAFE_NAME_CHARS, '');
}

/** The computer's `file.pull` answered with another file or size than it offered. */
export function swappedPullWords(computerName: string, fileName: string): { title: string; detail: string } {
  return {
    title: `${fileName} wasn't saved`,
    detail: `${computerName} sent something different from what it offered, so it wasn't saved.`,
  };
}

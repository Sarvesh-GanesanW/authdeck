import type { MacPermission } from './errors';
import type { ErrorCode } from './protocol';

/** What a device asked for, in words for the person at the computer. Never contains typed text. */
export interface ActivitySummary {
  title: string;
  detail: string;
}

export interface ActionFailure {
  code: ErrorCode;
  message: string;
  hint?: string;
  permission?: MacPermission;
}

/** Which transfer an event is about, for the desktop's transfers panel. */
export interface TransferLabel {
  transferId: string;
  deviceId: string;
  /** upload: device to computer; download: computer to device. */
  direction: 'upload' | 'download';
  /** The sanitized file name. */
  name: string;
}

/**
 * Structured events for a UI hosting the agent (the desktop app). The CLI ignores them and
 * keeps printing its log lines.
 */
export type AgentEvent =
  | { type: 'listening'; port: number; hosts: string[] }
  /**
   * The pairing window opened or closed, or its PIN or QR secret changed (after a pairing, or
   * after too many wrong PINs): read it again with RunningAgent.pairingWindow(). Never carries them.
   */
  | { type: 'pairing.changed' }
  /** The websites, the project folders, the shared keys or their marks changed, or a website asked to be let in. */
  | { type: 'websites.changed' }
  | { type: 'device.paired'; deviceId: string; deviceName: string }
  | { type: 'device.connected'; deviceId: string; deviceName: string }
  | { type: 'device.disconnected'; deviceId: string }
  | { type: 'device.revoked'; deviceId: string }
  /** `site` is set when a website asked for it: the website's address, as the browser named it. */
  | ({ type: 'action.started'; actionId: number; deviceName: string; at: number; site?: string } & ActivitySummary)
  | { type: 'action.finished'; actionId: number; ok: true; durationMs: number; exitCode?: number }
  | { type: 'action.finished'; actionId: number; ok: false; durationMs: number; failure: ActionFailure }
  /** At most about 4 a second per transfer, and once more when it ends. */
  | ({ type: 'transfer.progress'; bytesDone: number; bytesTotal: number; bytesPerSecond: number } & TransferLabel)
  /**
   * A transfer is over. `savedPath` is where a finished upload was saved (in `receiveDir`).
   * `expired`: never started within 10 minutes, or idle for a week.
   */
  | ({ type: 'transfer.ended'; outcome: 'done' | 'cancelled' | 'expired'; savedPath?: string; receiveDir?: string } & TransferLabel)
  /** The computer put a file up for a device (the window, the tray or `authdeck send`). */
  | ({ type: 'transfer.offered' } & OfferLabel)
  /**
   * An offer is over. accepted: the device took it, and `transferId` names the download that
   * follows. declined: the device said no. expired: not taken within 10 minutes. cancelled: on the
   * computer, or the device was unpaired. changed: the file changed or moved before it was taken.
   */
  | ({ type: 'transfer.offerEnded'; outcome: OfferOutcome; transferId?: string } & OfferLabel);

/** Which offer an event is about. */
export interface OfferLabel {
  offerId: string;
  deviceId: string;
  name: string;
  size: number;
}

export type OfferOutcome = 'accepted' | 'declined' | 'expired' | 'cancelled' | 'changed';

export type AgentEventListener = (event: AgentEvent) => void;

/** The events file transfer sends (transfer/service.ts). */
export type TransferEvent = Extract<AgentEvent, { type: `transfer.${string}` }>;

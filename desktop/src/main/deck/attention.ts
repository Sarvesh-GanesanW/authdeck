import type { DeckAttention, DeckAttentionReason } from '../../shared/deckBridge.ts';
import { DeckError } from './errors.ts';

const MAX_TITLE_LENGTH = 120;

/**
 * The notification's text under the title, written here per reason rather than taken from the
 * page, so a command line or its arguments never reach a notification (or a lock screen).
 */
const NOTICE_BODY: Record<DeckAttentionReason, string> = {
  'env-release': 'Allow or deny it in the deck.',
  'env-change': 'Review it in the deck.',
  'env-join': 'Approve or deny it in the deck.',
  'vault-approve': 'Approve or deny it in the deck.',
};

/** What the system notification shows for a request. */
export interface AttentionNotice {
  title: string;
  body: string;
}

/**
 * Checks the attention a page asked for and turns it into the notification: the page's title
 * (which names the set and the computer) and this module's body for the reason. A body the page
 * sent is never shown.
 */
export function attentionNotice(input: unknown): AttentionNotice {
  const { reason, title } = (typeof input === 'object' && input !== null ? input : {}) as Partial<Record<keyof DeckAttention, unknown>>;
  if (typeof reason !== 'string' || !Object.hasOwn(NOTICE_BODY, reason) || typeof title !== 'string') {
    throw new DeckError('bad-name', 'The deck asked for attention without a known reason and a title.');
  }
  return { title: title.slice(0, MAX_TITLE_LENGTH), body: NOTICE_BODY[reason as DeckAttentionReason] };
}

/** The window calls bringing it forward needs; BrowserWindow has them. */
export interface ForwardableWindow {
  isDestroyed(): boolean;
  showInactive(): void;
  moveTop(): void;
}

/**
 * Brings the deck forward without taking keyboard focus, so typing in another app isn't cut off
 * by a request. Where the system ignores showInactive's "inactive" (some Wayland compositors), it
 * shows as a plain show would.
 */
export function bringForwardWithoutFocus(window: ForwardableWindow): void {
  if (window.isDestroyed()) return;
  window.showInactive();
  window.moveTop();
}

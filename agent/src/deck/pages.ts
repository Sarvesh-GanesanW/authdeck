/**
 * The keys as a phone or tablet shares them: checked before they are kept, and turned into what a
 * website may see of them.
 */
import crypto from 'node:crypto';
import { validateAction } from '../actions/validate';
import { badRequest } from '../errors';
import { printableName } from '../pairing';
import type { Action, DeckKeyView, DeckRun, HotkeyAction, SharedIcon, SharedKey, SharedPage, StepAction } from '../protocol';
import { clip } from '../resultLimits';

/** As many as a deck may have in the app. */
export const MAX_SHARED_PAGES = 100;
export const MAX_SHARED_SLOTS = 120;
const MAX_ID_CHARS = 128;
const MAX_NAME_CHARS = 80;
const MAX_WORD_CHARS = 64;
const MAX_PATH_CHARS = 4096;
const MAX_APP_ID_CHARS = 256;

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_CHARS;
const isWord = (value: unknown): value is string => typeof value === 'string' && value.length <= MAX_WORD_CHARS && /^[a-z0-9:_-]+$/i.test(value);

/** Pages from a paired device, checked field by field. Throws bad_request. */
export function checkedPages(value: unknown): SharedPage[] {
  if (!Array.isArray(value) || value.length > MAX_SHARED_PAGES) throw badRequest(`"pages" must be a list of at most ${MAX_SHARED_PAGES} pages.`);
  return value.map((page) => {
    if (!isFields(page) || !isId(page.id) || typeof page.name !== 'string' || !Array.isArray(page.slots) || page.slots.length > MAX_SHARED_SLOTS) throw badRequest('A shared page is not valid.');
    if (page.cwd !== undefined && (typeof page.cwd !== 'string' || page.cwd.length > MAX_PATH_CHARS)) throw badRequest('The folder of a shared page is not valid.');
    return { id: page.id, name: named(page.name), ...(page.cwd ? { cwd: page.cwd } : {}), slots: page.slots.map((slot) => (slot === null ? null : checkedKey(slot))) };
  });
}

function checkedKey(value: unknown): SharedKey | null {
  if (!isFields(value) || !isId(value.id) || typeof value.label !== 'string' || !isWord(value.color)) throw badRequest('A shared key is not valid.');
  const action = validateAction(value.action);
  // A key that types a code or a secret stays on the phone, even if one is sent; so does a key no website shows.
  if (stepsOf(action).some((step) => step.type === 'text' && step.secret === true) || wouldTypeIntoPage(action)) return null;
  return { id: value.id, label: named(value.label), icon: checkedIcon(value.icon), color: value.color, action, ...(value.ask === true ? { ask: true } : {}) };
}

function checkedIcon(value: unknown): SharedIcon {
  if (isFields(value) && value.kind === 'glyph' && isWord(value.name)) return { kind: 'glyph', name: value.name };
  if (isFields(value) && value.kind === 'app' && typeof value.appId === 'string' && value.appId.length > 0 && value.appId.length <= MAX_APP_ID_CHARS) return { kind: 'app', appId: value.appId };
  return { kind: 'none' };
}

const named = (text: string) => clip(printableName(text), MAX_NAME_CHARS);

export function stepsOf(action: Action): StepAction[] {
  return action.type === 'macro' ? action.steps.map((step) => step.action) : [action];
}

/** A key that opens a terminal or runs a command: the ones "ask here first" is offered for. */
export function runsCommand(action: Action): boolean {
  return stepsOf(action).some((step) => step.type === 'command');
}

const PASTE_MODIFIERS = new Set(['mod', 'ctrl', 'meta']);
/** Ids of browsers, on all three systems: with one of them in front, the website itself may be in front. */
const BROWSER_ID = /chrom|msedge|microsoft edge|edgemac|firefox|librewolf|brave|opera|vivaldi|safari|browser/i;

/** A letter, digit or sign alone (or with Shift) is typed; with any other modifier it is a shortcut. */
function typesOrPastes({ key, modifiers }: HotkeyAction): boolean {
  if (key === 'v' && modifiers.some((m) => PASTE_MODIFIERS.has(m))) return true;
  return key.length === 1 && modifiers.every((m) => m === 'shift');
}

/**
 * Whether a press from a website would put text into the website itself. The browser is in front
 * then, so text a key types, or the clipboard a key pastes, would land in the page, and an attacked
 * page could read it. Such a key is not kept and not shown, unless it brings its own app forward first,
 * and that app is no browser.
 */
export function wouldTypeIntoPage(action: Action): boolean {
  let ownAppInFront = false;
  for (const step of stepsOf(action)) {
    if (step.type === 'hotkey') {
      if (step.focusAppId) ownAppInFront = !BROWSER_ID.test(step.focusAppId);
      if (typesOrPastes(step) && !ownAppInFront) return true;
    } else if (step.type === 'text') {
      if (!ownAppInFront) return true;
    } else {
      // It may bring anything forward, also the browser.
      ownAppInFront = false;
    }
  }
  return false;
}

/** How a website names a key: the same key of the same device always gets the same id, which says nothing about either. */
export function publicKeyId(deviceId: string, pageId: string, keyId: string): string {
  return crypto.createHash('sha256').update(JSON.stringify([deviceId, pageId, keyId])).digest('base64url').slice(0, 24);
}

/** A name for a key without one. Never its command, link or path. */
function kindName(action: Action): string {
  switch (action.type) {
    case 'launch':
      return 'Open an app';
    case 'hotkey':
      return 'Shortcut';
    case 'text':
      return 'Type text';
    case 'command':
      return 'Command';
    case 'url':
      return 'Open a link';
    case 'open':
      return 'Open';
    case 'macro':
      return 'Several steps';
  }
}

/** Built field by field, so nothing a key gets later can slip through to a website. */
export function keyView(id: string, key: SharedKey, asks: boolean, last: DeckRun | null): DeckKeyView {
  const icon: DeckKeyView['icon'] = key.icon.kind === 'glyph' ? { kind: 'glyph', name: key.icon.name } : { kind: key.icon.kind };
  return { id, label: key.label || kindName(key.action), icon, color: key.color, asks, last };
}

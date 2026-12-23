/**
 * Hands this device's keys to the computer when a website may show them there (protocol "The deck
 * on a website"). The computer asks for them only while a website is on its list, which only the
 * person at the computer can change. Keys that show or type a two-factor code never leave the device.
 */
import { DECK_FEATURE, type DeckMethods, type SharedKey, type SharedPage } from '../protocol';
import { useLive } from '../state/live';
import type { Deck, DeckKey } from '../state/model';
import { entryFor, useStore } from '../state/store';
import { utf8Encode } from '../vault/bytes';
import { onDeckEvent } from './client';
import { connection } from './connection';

/** Changes made one after another (moving keys around) are sent once, this long after the last. */
export const SHARE_AFTER_MS = 1500;
/** The computer reads messages up to 1 MB; a deck past this is shared without its last pages. */
const MAX_SHARED_BYTES = 900_000;

function sharedKey(key: DeckKey | null): SharedKey | null {
  if (!key?.action || key.otp) return null;
  const steps = key.action.type === 'macro' ? key.action.steps.map((step) => step.action) : [key.action];
  if (steps.some((step) => step.type === 'text' && step.secret)) return null;
  return { id: key.id, label: key.label, icon: key.icon, color: key.color, action: key.action };
}

/** The deck as the computer keeps it: what each key does, and nothing about two-factor codes. */
export function sharedPages(deck: Deck): SharedPage[] {
  const pages: SharedPage[] = [];
  let bytes = 0;
  for (const page of deck.pages) {
    const slots = page.slots.map(sharedKey);
    while (slots.length > 0 && slots[slots.length - 1] === null) slots.pop();
    if (slots.length === 0) continue;
    const shared: SharedPage = { id: page.id, name: page.name, ...(page.cwd ? { cwd: page.cwd } : {}), slots };
    bytes += utf8Encode(JSON.stringify(shared)).length;
    if (bytes > MAX_SHARED_BYTES) break;
    pages.push(shared);
  }
  return pages;
}

/** Sends deck.share to the active computer. */
export type Share = (pages: SharedPage[] | null) => Promise<DeckMethods['deck.share']['result']>;

/** connection.request is typed over protocol 2's methods; it hands any method to the session. */
const toComputer: Share = (pages) => (connection.request as unknown as (method: 'deck.share', params: { pages: SharedPage[] | null }) => ReturnType<Share>)('deck.share', { pages });

/** Keeps the computer's copy current while it wants one. Returns what stops it. `share` is passed in so tests can stand in. */
export function startDeckShare(share: Share = toComputer): () => void {
  let wanted = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const activeDeck = (): Deck | undefined => {
    const { activeId, decks } = useStore.getState();
    // Between two computers the store names the new one before its session is up.
    return activeId !== null && useLive.getState().agent?.agentId === activeId ? entryFor(decks, activeId) : undefined;
  };
  // A computer that went away, or an answer that failed, is asked again at the next connection.
  const tell = async (pages: SharedPage[] | null): Promise<void> => {
    try {
      wanted = (await share(pages)).wanted;
    } catch {
      wanted = false;
    }
  };
  const send = async (): Promise<void> => {
    const deck = activeDeck();
    if (wanted && deck) await tell(sharedPages(deck));
  };
  const later = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void send();
    }, SHARE_AFTER_MS);
  };

  const stopLive = useLive.subscribe((live, before) => {
    const online = live.status === 'online' && live.agent !== null;
    if (online && !(before.status === 'online' && before.agent === live.agent)) {
      wanted = false;
      if (live.agent!.features?.includes(DECK_FEATURE)) void tell(null).then(send);
    } else if (!online) wanted = false;
  });
  const stopStore = useStore.subscribe((state, before) => {
    if (wanted && state.decks !== before.decks) later();
  });
  const stopEvents = onDeckEvent(({ data }) => {
    wanted = data.wanted;
    void send();
  });
  return () => {
    if (timer) clearTimeout(timer);
    stopLive();
    stopStore();
    stopEvents();
  };
}

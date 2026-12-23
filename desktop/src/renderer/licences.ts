/** The page of licences: one long text, left again with Done. */
import { licenceParagraphs } from '../../../app/src/legal/paragraphs';
import type { DesktopApi } from '../shared/state';
import { h, key } from './dom';

const UNREADABLE = 'This page could not be read. The same text is in the file THIRD-PARTY-LICENCES.txt that came with AuthDeck Agent.';

/**
 * Made once when the text has come and then left as it is: the window is drawn again at every new
 * state, and a page drawn again would lose where a reader is.
 */
let page: HTMLElement | null = null;
let shown = false;
/** The text didn't come: the next opening asks for it again. */
let unread = false;

export function showsLicences(): boolean {
  return shown;
}

export function closeLicences(): void {
  shown = false;
  if (unread) page = null;
  unread = false;
}

export function openLicences(api: DesktopApi, redraw: () => void): void {
  if (shown) return;
  shown = true;
  if (!page) {
    page = key(h('section', { class: 'licences', attrs: { tabindex: '0', 'aria-labelledby': 'licences-title' } }, [h('h2', { class: 'panel-title', attrs: { id: 'licences-title' } }, ['Licences'])]), 'licences-page');
    const made = page;
    void api.readLicences().then((text) => {
      if (text === null) {
        made.append(h('p', {}, [UNREADABLE]));
        unread = true;
        return;
      }
      made.append(...licenceParagraphs(text).map(({ heading, text: words }) => h(heading ? 'h3' : 'p', {}, [words])));
    });
  }
  redraw();
  page?.scrollTo(0, 0);
  page?.focus();
}

/** The page, or null when something else is to be seen. */
export function licencesPage(): HTMLElement | null {
  return shown ? page : null;
}

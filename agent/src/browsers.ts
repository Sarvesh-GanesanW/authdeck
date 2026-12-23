/**
 * Which programs are browsers, from the names and ids the three systems use. A website that presses
 * a key is in front in one of them, so text meant for "the app in front" would land in the website.
 */

/** Parts of a name that only browsers have, and apps a browser made of a website (crx_, WebApp). */
const BROWSER_PARTS = [
  'browser', 'chrom', 'crx_', 'msedge', 'microsoft edge', 'edgemac', 'firefox', 'librewolf', 'waterfox', 'icecat', 'floorp', 'palemoon', 'pale moon', 'seamonkey', 'basilisk', 'mullvad',
  'brave', 'opera', 'vivaldi', 'safari', 'yandex', 'maxthon', 'duckduckgo', 'kagimacos', 'thorium', 'cromite', 'epiphany', 'konqueror', 'falkon', 'midori', 'internet explorer', 'iexplore', 'ladybird', 'coccoc', 'slimjet',
];
/** Short names, which other words hold too ("Archive", "Zendesk"): they count only alone. */
const BROWSER_WORDS = ['arc', 'dia', 'zen', 'comet', 'orion', 'atlas', 'whale', 'helium', 'iridium', 'puffin'];
const BROWSER = new RegExp(`${BROWSER_PARTS.join('|')}|(?<![a-z0-9])(?:${BROWSER_WORDS.join('|')})(?![a-z0-9])`, 'i');

/** Whether an app id, a path or a name is that of a browser. One too many costs a key on a website, one too few shows it what is typed. */
export function looksLikeBrowser(name: string): boolean {
  return BROWSER.test(name);
}

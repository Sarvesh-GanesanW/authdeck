/**
 * The row at the top of the deck's window, also run inside the page: there and in the colour of the paper,
 * over everything else, with no word or button of the page under it.
 */
export function auditWindowBar() {
  const problems = new Set();
  const bar = document.querySelector('[data-window-bar]');
  const framed = !navigator.windowControlsOverlay || !navigator.windowControlsOverlay.visible;
  if (framed) return bar ? ['the window has its frame twice'] : [];
  if (!bar) return ['the window has no row for its buttons'];
  const { height, width, top, left } = bar.getBoundingClientRect();
  if (height !== 36 || top !== 0 || left !== 0 || width !== innerWidth) problems.add(`the row of the window is ${width} by ${height} at ${left}, ${top}`);
  const hex = (text) => '#' + /rgba?\((\d+), (\d+), (\d+)/.exec(text).slice(1).map((n) => Number(n).toString(16).padStart(2, '0')).join('');
  const papers = [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.content.toLowerCase());
  if (papers.length !== 1 || papers[0] !== hex(getComputedStyle(bar).backgroundColor)) problems.add(`the row is ${hex(getComputedStyle(bar).backgroundColor)}, the page names ${papers.join(', ') || 'no colour'}`);
  if (getComputedStyle(bar).getPropertyValue('app-region') !== 'drag' && getComputedStyle(bar).getPropertyValue('-webkit-app-region') !== 'drag') problems.add('the window cannot be dragged by its row');
  for (const x of [2, innerWidth * 0.25, innerWidth / 2, innerWidth * 0.75, innerWidth - 2]) {
    const all = document.elementsFromPoint(x, 18).filter((e) => !bar.contains(e));
    const own = getComputedStyle(bar).pointerEvents === 'none' || document.elementFromPoint(x, 18) === null || bar.contains(document.elementFromPoint(x, 18));
    if (!own) problems.add(`the row lies under ${all[0]?.getAttribute('aria-label') ?? all[0]?.tagName}`);
  }
  const area = navigator.windowControlsOverlay.getTitlebarAreaRect();
  for (const e of bar.querySelectorAll('svg, [dir]')) {
    const r = e.getBoundingClientRect();
    if (r.left < area.left || r.right > area.right) problems.add('the name lies under the buttons of the window');
  }
  for (const e of document.querySelectorAll('[role="button"],[role="tab"],[role="menuitem"],[role="switch"],button,input,textarea,a,[dir]')) {
    if (bar.contains(e) || e.closest('[inert],[aria-hidden="true"]') || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const r = e.getBoundingClientRect();
    let from = r.top;
    let to = r.bottom;
    for (let n = e.parentElement; n && n !== document.body; n = n.parentElement) {
      if (getComputedStyle(n).overflowY === 'visible') continue;
      const c = n.getBoundingClientRect();
      from = Math.max(from, c.top);
      to = Math.min(to, c.bottom);
    }
    if (r.width > 1 && to - from > 1 && r.right > 0 && r.left < innerWidth && from < height - 0.5 && to > 0) problems.add(`under the row of the window: "${(e.getAttribute('aria-label') || e.textContent || e.tagName).trim().slice(0, 50)}"`);
  }
  return [...problems];
}

/**
 * Runs inside the page (tools/try-look.mjs hands it over as text, so it uses nothing from outside).
 * Looks at everything visible and gives back what is wrong with it. `more` is true after it has
 * scrolled further down and there is something new to look at. With `back` it only scrolls up again.
 */
export function audit({ first, back, cut = [], press = 44 } = {}) {
  // A finger needs 44; a window worked with a mouse says so with `press`: a row of its menus is 32 high.
  const MIN_PRESS = press;
  const mouse = press < 44;
  const scrollers = () =>
    [...document.querySelectorAll('*')].filter((e) => {
      const s = getComputedStyle(e);
      const r = e.getBoundingClientRect();
      return /auto|scroll/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 4 && r.width > 40 && r.height > 40 && e.checkVisibility({ opacityProperty: true });
    });
  if (first || back) {
    for (const e of scrollers()) e.scrollTop = 0;
    if (back) return { problems: [], more: false };
  }

  const problems = new Set();
  const vw = innerWidth;
  const vh = innerHeight;
  const mayCut = cut.map((c) => new RegExp(c.replace(/^\/|\/[a-z]*$/g, '')));

  // Pictures and plates don't take the pointer; for looking they must.
  const reach = document.createElement('style');
  reach.textContent = ':is(#any-id-outweighs-a-class,html) *{pointer-events:auto!important}';
  document.head.appendChild(reach);

  const parse = (text) => {
    const m = /rgba?\(([^)]+)\)/.exec(text ?? '');
    if (!m) return null;
    const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return [r, g, b, a];
  };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const lum = (c) => {
    const [r, g, b] = c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const opacityOf = (e) => {
    let o = 1;
    for (let n = e; n && n !== document.documentElement; n = n.parentElement) o *= Number(getComputedStyle(n).opacity);
    return o;
  };
  const related = (a, b) => a.contains(b) || b.contains(a);
  const background = (e) => parse(getComputedStyle(e).backgroundColor);

  /** The colour under `e` at a point, or null when something else lies over it there. */
  const paperAt = (e, x, y) => {
    if (x < 0 || y < 0 || x >= vw || y >= vh) return null;
    const stack = document.elementsFromPoint(x, y);
    const at = stack.findIndex((n) => n === e || e.contains(n));
    if (at < 0) return null;
    for (const n of stack.slice(0, at)) {
      const bg = background(n);
      if (!related(n, e) && bg && bg[3] * opacityOf(n) > 0.02) return null;
    }
    let paper = [255, 255, 255, 1];
    for (const n of stack.slice(at).reverse()) {
      if (e.contains(n) && n !== e) continue;
      const bg = background(n);
      if (bg && bg[3] > 0) paper = over([bg[0], bg[1], bg[2], bg[3] * opacityOf(n)], paper);
    }
    return paper;
  };
  const words = (e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const nameOf = (e) => e.getAttribute('aria-label') || words(e) || e.getAttribute('placeholder') || e.tagName.toLowerCase();
  const switchedOff = (e) => !!e.closest('[aria-disabled="true"],[disabled]');

  /** The part of the rectangle that isn't clipped by what `e` lies in; also whether it was clipped without a way to scroll. */
  const clip = (e, rect) => {
    const seen = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    let lost = false;
    for (let n = e.parentElement; n && n !== document.body; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
      const r = n.getBoundingClientRect();
      const scrollsX = /auto|scroll/.test(s.overflowX) && n.scrollWidth > n.clientWidth + 1;
      const scrollsY = /auto|scroll/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 1;
      if (!scrollsX && !scrollsY && r.width > 2 && r.height > 2) {
        const part = (seen.left < r.left - 1.5 && seen.right > r.left) || (seen.right > r.right + 1.5 && seen.left < r.right) || (seen.top < r.top - 1.5 && seen.bottom > r.top) || (seen.bottom > r.bottom + 1.5 && seen.top < r.bottom);
        if (part) lost = true;
      }
      seen.left = Math.max(seen.left, r.left);
      seen.right = Math.min(seen.right, r.right);
      seen.top = Math.max(seen.top, r.top);
      seen.bottom = Math.min(seen.bottom, r.bottom);
    }
    return { ...seen, lost, empty: seen.right - seen.left < 2 || seen.bottom - seen.top < 2 };
  };
  const inScroller = (e) => {
    for (let n = e.parentElement; n && n !== document.body; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (/auto|scroll/.test(s.overflowX + s.overflowY) && (n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1)) return true;
    }
    return false;
  };

  // Words.
  const texts = [];
  for (const e of document.querySelectorAll('body *')) {
    const own = [...e.childNodes].filter((n) => n.nodeType === 3 && n.data.trim());
    if (own.length === 0 || e.closest('script,style,noscript,[aria-hidden="true"]')) continue;
    if (!e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || opacityOf(e) < 0.05) continue;
    // Word by word: the space at the end of a line hangs over its edge and is no ink.
    const lines = own.flatMap((node) =>
      [...node.data.matchAll(/\S+/g)].flatMap((word) => {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        return [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
      }),
    );
    if (lines.length === 0) continue;
    const box = e.getBoundingClientRect();
    const style = getComputedStyle(e);
    const cutsItself = style.overflowX !== 'visible' || style.overflowY !== 'visible';
    const ink = {
      left: Math.min(...lines.map((r) => r.left)),
      right: Math.max(...lines.map((r) => r.right)),
      top: Math.min(...lines.map((r) => r.top)),
      bottom: Math.max(...lines.map((r) => r.bottom)),
    };
    const shown = cutsItself ? { left: Math.max(ink.left, box.left), right: Math.min(ink.right, box.right), top: Math.max(ink.top, box.top), bottom: Math.min(ink.bottom, box.bottom) } : ink;
    const seen = clip(e, shown);
    if (seen.empty || seen.right <= 0 || seen.left >= vw || seen.bottom <= 0 || seen.top >= vh) continue;
    const middle = lines[0];
    const inside = (at, from, to, end) => Math.min(Math.max(at, from + 1, 0), to - 1, end - 1);
    const x = inside((middle.left + middle.right) / 2, seen.left, seen.right, vw);
    const y = inside((middle.top + middle.bottom) / 2, seen.top, seen.bottom, vh);
    const paper = paperAt(e, x, y);
    if (!paper) continue;
    const say = words(e);
    const allowed = mayCut.some((c) => c.test(say));

    if (cutsItself && !allowed && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 3)) problems.add(`cut off: "${say}"`);
    if (seen.lost) problems.add(`runs out of what it lies in: "${say}"`);
    if ((shown.left < -1 || shown.right > vw + 1) && !inScroller(e)) problems.add(`outside of the screen: "${say}"`);
    if (!/Geist/.test(style.fontFamily)) problems.add(`not in Geist (${style.fontFamily.slice(0, 40)}): "${say}"`);

    const ink3 = parse(style.color);
    if (ink3) {
      const size = parseFloat(style.fontSize);
      const need = size >= 24 ? 3 : 4.5;
      const r = ratio(over([ink3[0], ink3[1], ink3[2], ink3[3] * opacityOf(e)], paper), paper);
      if (r < need - 0.02 && !switchedOff(e)) problems.add(`too pale, ${r.toFixed(1)} to 1: "${say}"`);
    }
    texts.push({ e, seen, say });
  }
  for (let i = 0; i < texts.length; i++) {
    for (let k = i + 1; k < texts.length; k++) {
      const a = texts[i];
      const b = texts[k];
      const w = Math.min(a.seen.right, b.seen.right) - Math.max(a.seen.left, b.seen.left);
      const h = Math.min(a.seen.bottom, b.seen.bottom) - Math.max(a.seen.top, b.seen.top);
      if (w <= 3 || h <= 4 || related(a.e, b.e)) continue;
      // A pane that lies over the one of them covers it: only words that show through each other count.
      const x = Math.max(a.seen.left, b.seen.left) + w / 2;
      const y = Math.max(a.seen.top, b.seen.top) + h / 2;
      if (paperAt(a.e, x, y) && paperAt(b.e, x, y)) problems.add(`lies on other words: "${a.say}" and "${b.say}"`);
    }
  }

  // Signs.
  for (const svg of document.querySelectorAll('svg')) {
    const r = svg.getBoundingClientRect();
    if (r.width < 8 || r.width > 50 || !svg.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    const seen = clip(svg, r);
    if (seen.empty || r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;
    const lines = [...svg.querySelectorAll('path,circle')].map((p) => parse(getComputedStyle(p).stroke)).filter(Boolean);
    const paper = lines.length > 0 && paperAt(svg, (r.left + r.right) / 2, (r.top + r.bottom) / 2);
    if (!paper || switchedOff(svg)) continue;
    // A ring of time has a pale track under it: the line that stands out most counts.
    const got = Math.max(...lines.map((line) => ratio(over([line[0], line[1], line[2], line[3] * opacityOf(svg)], paper), paper)));
    const owner = svg.closest('[aria-label],[role]');
    if (got < 2.98) problems.add(`sign too pale, ${got.toFixed(1)} to 1: in "${owner ? nameOf(owner) : words(svg.parentElement?.parentElement ?? svg)}"`);
  }

  // Drawings stand free: what reaches over the edge of its box is cut off there.
  for (const svg of document.querySelectorAll('svg')) {
    const r = svg.getBoundingClientRect();
    if (r.width <= 50 || !svg.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    const over = Math.max(...[...svg.querySelectorAll(':is(path,circle,rect):not(defs *,pattern *)')].map((e) => e.getBoundingClientRect()).map((e) => Math.max(r.left - e.left, r.top - e.top, e.right - r.right, e.bottom - r.bottom)));
    if (over > 0.5) problems.add(`a drawing ${Math.round(r.width)} wide is cut off, ${over.toFixed(1)} too much`);
    if (clip(svg, r).lost) problems.add(`a drawing ${Math.round(r.width)} wide runs out of what it lies in`);
  }

  // Things to press. A small one in the corner of a larger one (taking a key away) may be smaller.
  const CORNER = mouse ? 22 : 32;
  const pressed = [];
  const PRESSES = 'button,a[href],input,textarea,[role="button"],[role="tab"],[role="radio"],[role="switch"],[role="checkbox"],[role="link"],[role="menuitem"]';
  const covers = (r, seen) => r.left <= seen.left + 1 && r.right >= seen.right - 1 && r.top <= seen.top + 1 && r.bottom >= seen.bottom - 1;
  for (const e of document.querySelectorAll(PRESSES)) {
    if (!e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || opacityOf(e) < 0.05 || e.closest('[aria-hidden="true"]')) continue;
    const r = e.getBoundingClientRect();
    const seen = clip(e, r);
    if (r.width < 2 || seen.empty || seen.right <= 1 || seen.left >= vw - 1 || seen.bottom <= 1 || seen.top >= vh - 1) continue;
    const x = (Math.max(seen.left, 0) + Math.min(seen.right, vw)) / 2;
    const y = (Math.max(seen.top, 0) + Math.min(seen.bottom, vh)) / 2;
    if (paperAt(e, x, y) === null) continue;
    // A sheet or a pane over all of it: it can't be pressed now, so nothing lies on it by mistake.
    const layer = document.elementFromPoint(Math.min(Math.max(x, 0), vw - 1), Math.min(Math.max(y, 0), vh - 1));
    if (layer && !related(layer, e) && !layer.closest(PRESSES) && covers(layer.getBoundingClientRect(), seen)) continue;
    const say = nameOf(e);
    if (!e.getAttribute('aria-label') && !words(e) && !e.getAttribute('placeholder')) problems.add(`nameless: ${e.outerHTML.slice(0, 80)}`);
    const field = /INPUT|TEXTAREA/.test(e.tagName);
    // A link between words may be lower than a button; its touch area reaches further than its box.
    const least = field || e.getAttribute('role') === 'link' ? 30 : e.getAttribute('role') === 'switch' && mouse ? 20 : MIN_PRESS;
    if ((r.left < -1 || r.right > vw + 1) && !inScroller(e)) problems.add(`outside of the screen: "${say}"`);
    pressed.push({ e, seen, say, least, field, r, size: r.width * r.height, wide: r.width > vw * 0.95 && r.height > vh * 0.95 });
  }
  const corner = new Set();
  for (let i = 0; i < pressed.length; i++) {
    for (let k = i + 1; k < pressed.length; k++) {
      const a = pressed[i];
      const b = pressed[k];
      if (a.wide || b.wide || related(a.e, b.e)) continue;
      // A message comes to lie over the header for a moment, in a layer of its own.
      if (!!a.e.closest('[role="alert"]') !== !!b.e.closest('[role="alert"]')) continue;
      const w = Math.min(a.seen.right, b.seen.right) - Math.max(a.seen.left, b.seen.left);
      const h = Math.min(a.seen.bottom, b.seen.bottom) - Math.max(a.seen.top, b.seen.top);
      if (w <= 6 || h <= 6) continue;
      const [small, large] = a.size < b.size ? [a, b] : [b, a];
      const atCorner = (small.r.left <= large.r.left || small.r.right >= large.r.right) && (small.r.top <= large.r.top || small.r.bottom >= large.r.bottom);
      if (atCorner && small.size < large.size * 0.3) corner.add(small);
      else problems.add(`lies on another button: "${a.say}" and "${b.say}"`);
    }
  }
  for (const p of pressed) {
    const [w, h] = corner.has(p) ? [CORNER, CORNER] : [MIN_PRESS, p.least];
    if (p.r.width < w - 0.6 && !p.field) problems.add(`narrow to press, ${Math.round(p.r.width)} wide: "${p.say}"`);
    if (p.r.height < h - 0.6) problems.add(`low to press, ${Math.round(p.r.height)} high: "${p.say}"`);
  }

  if (document.documentElement.scrollWidth > vw + 1) problems.add(`the page is ${document.documentElement.scrollWidth - vw} wider than the screen`);
  reach.remove();

  // Further down: the scroller that is on top.
  let more = false;
  for (const e of scrollers().reverse()) {
    const r = e.getBoundingClientRect();
    const top = document.elementFromPoint(Math.min(vw - 1, Math.max(0, r.left + r.width / 2)), Math.min(vh - 1, Math.max(0, r.top + r.height / 2)));
    if (!top || !e.contains(top)) continue;
    const was = e.scrollTop;
    e.scrollTop = was + e.clientHeight * 0.8;
    if (e.scrollTop > was + 1) more = true;
  }
  return { problems: [...problems], more };
}

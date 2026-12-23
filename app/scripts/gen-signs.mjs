// Builds src/ui/signs.ts from the lucide-react-native package (a dev dependency): the outlines of the
// signs AuthDeck offers, each as one path, so a sign is one shape to draw and the app carries no unused ones.
// Run: node scripts/gen-signs.mjs
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = join(root, 'node_modules', 'lucide-react-native');
const dir = join(pkg, 'dist', 'esm', 'icons');
const version = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version;
const license = readFileSync(join(pkg, 'LICENSE'), 'utf8').trim();

/** Everything a coder, a team or a home might want on a key; the rest of the set stays out. */
const FAMILIES =
  /^(app-window|archive|arrow-|at-sign|badge|battery|bell|binary|blocks|bluetooth|book-|bookmark|bot|box|braces|brackets|branch|brain|briefcase|bug|building|cable|calculator|calendar|camera|chart-|check|chevron|circle-(?!small)|clipboard|clock|cloud|code|cog|columns-|command|compass|component|computer|container|copy|corner-|cpu|credit-card|database|delete|diff|disc|dollar-sign|door-|download|ellipsis|equal|ethernet|expand|external-link|eye|face-|fast-forward|file|fingerprint|flag|flame$|flask|focus|folder|fullscreen|funnel|gamepad|gauge|git-|globe|grip|grid-|hammer|hard-drive|hash|heading-|headphone|headset|history|hourglass|house|id-card|image|import|inbox|infinity|info|iteration|kanban|key|languages|laptop|layers|layout-|letter-[a-z]$|library|lightbulb|link|list|loader|locate|lock|log-|logs|magnet|mail|map|maximize|megaphone|memory-stick|menu|message|messages|mic|microscope|minimize|minus|monitor|moon|mouse|move|network|newspaper|notebook|notepad|octagon|option|package|palette|panel|paperclip|pause|pen|percent|phone|pi$|picture|pin|pipette|play|plug|plus|pocket-knife|pointer|power|presentation|printer|projector|puzzle|qr-code|quote|radar|radio|receipt|recycle|redo|refresh|regex|repeat|replace|reply|rewind|rocket|rotate-|route|router|rows-|rss|ruler|save|scale|scan|scissors|screen-share|scroll|search|section|send|server|settings|share|shield|shopping|shrink|shuffle|sigma|signal|signature|siren|skip-|skull|slash|sliders|smartphone|space$|spell-check|split|square|stamp|star|step-|sticky-note|store|strikethrough|sun|swatch|table|tablet|tag|target|telescope|terminal|test-tube|text-|thumbs|ticket|timeline|timer|toggle|toolbox|tower-control|traffic-cone|trash|trending|triangle$|triangle-exclamation|trophy|truck$|tv|type|umbrella$|underline|undo|unlink|unplug|upload|usb|user|variable|vault|view|video|voicemail|volume|wallet|wand|watch|webcam|webhook|wifi|wind$|worm|wrench|workflow|x$|zap|zoom)/;
/** Members of those families nobody would look for on a key. */
const LEFT_OUT = /(-enter|-exit|-inside|-corner|-tunnel|zodiac|padding|disc-album-off|user-round-group|rotate-3d|-baby)$/;

const files = readdirSync(dir).filter((f) => f.endsWith('.mjs'));
const nodes = new Map();
for (const file of files) {
  const source = readFileSync(join(dir, file), 'utf8');
  const data = source.match(/__iconData = (\{[\s\S]*?\n\});/);
  // Files without drawing data only pass on another sign under an old name.
  if (data) nodes.set(file.slice(0, -4), new Function(`return ${data[1]}`)().node);
}

/** Names the app itself uses, and those older decks lead to. */
const used = new Set();
const old = readFileSync(join(root, 'src', 'ui', 'oldSigns.ts'), 'utf8');
for (const [, name] of old.matchAll(/: '([a-z0-9-]+)'/g)) used.add(name);
for (const letter of 'abcdefghijklmnopqrstuvwxyz') used.add(`circle-letter-${letter}`);
for (const name of JSON.parse(readFileSync(join(root, 'test', 'oldSignNames.json'), 'utf8')).pixel) if (nodes.has(name)) used.add(name);
for (const name of used) if (!nodes.has(name)) throw new Error(`${name} is not a lucide sign`);

const names = [...nodes.keys()].filter((n) => used.has(n) || (FAMILIES.test(n) && !LEFT_OUT.test(n))).sort();

const n = (v) => String(Math.round(Number(v) * 1000) / 1000);
const NUMBER = '[-+]?(?:\\d*\\.\\d+|\\d+)';
const FIRST_POINT = new RegExp(`^m\\s*(${NUMBER})[\\s,]*(${NUMBER})\\s*`);
/** A path starting with a relative "m" would start from the end of the one before it: make its start absolute. */
function joinable(d) {
  const first = d.match(FIRST_POINT);
  if (!first) return d;
  const rest = d.slice(first[0].length);
  // More points after the first are lines, still relative ones.
  return `M${first[1]} ${first[2]}${/^[-+.\d]/.test(rest) ? 'l' : ''}${rest}`;
}

/** Any lucide shape as path data. */
function outline([tag, a]) {
  switch (tag) {
    case 'path':
      return joinable(a.d);
    case 'line':
      return `M${a.x1} ${a.y1}L${a.x2} ${a.y2}`;
    case 'polyline':
      return `M${a.points.trim().replace(/\s+/g, ' ')}`;
    case 'polygon':
      return `M${a.points.trim().replace(/\s+/g, ' ')}Z`;
    case 'circle':
    case 'ellipse': {
      const rx = Number(a.rx ?? a.r);
      const ry = Number(a.ry ?? a.r);
      return `M${n(a.cx - rx)} ${a.cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0Z`;
    }
    case 'rect': {
      const [x, y, w, h] = [a.x ?? 0, a.y ?? 0, a.width, a.height].map(Number);
      const rx = Math.min(Number(a.rx ?? a.ry ?? 0), w / 2);
      const ry = Math.min(Number(a.ry ?? a.rx ?? 0), h / 2);
      if (!rx || !ry) return `M${x} ${y}h${w}v${h}h${-w}Z`;
      const arc = (dx, dy) => `a${rx} ${ry} 0 0 1 ${n(dx)} ${n(dy)}`;
      return `M${n(x + rx)} ${y}h${n(w - 2 * rx)}${arc(rx, ry)}v${n(h - 2 * ry)}${arc(-rx, ry)}h${n(2 * rx - w)}${arc(-rx, -ry)}v${n(2 * ry - h)}${arc(rx, -ry)}Z`;
    }
    default:
      throw new Error(`no outline for <${tag}>`);
  }
}

const signs = Object.fromEntries(names.map((name) => [name, nodes.get(name).map(outline).join('')]));

const out = `/* eslint-disable */
// Generated by scripts/gen-signs.mjs from lucide ${version}. Do not edit by hand.
//
${license
  .split('\n')
  .map((l) => `// ${l}`.trimEnd())
  .join('\n')}

/** The outline of every sign a key can carry (24 x 24 view box, drawn with a line, never filled). */
export const SIGNS = ${JSON.stringify(signs, null, 0).replace(/","/g, '",\n"').replace('{', '{\n').replace(/\}$/, ',\n}')} as const;

export type GlyphName = keyof typeof SIGNS;

/** Every name, sorted. */
export const GLYPH_NAMES = Object.keys(SIGNS) as GlyphName[];
`;
writeFileSync(join(root, 'src', 'ui', 'signs.ts'), out);
console.log(`wrote ${names.length} signs, ${Math.round(out.length / 1024)} KB`);

// The window of AuthDeck Agent draws the same signs: the few it needs go into a file of its own,
// with the licence text the built window carries beside it.
const renderer = join(root, '..', 'desktop', 'src', 'renderer');
const WINDOW_SIGNS = [
  'check',
  'chevron-down',
  'circle-x',
  'clock',
  'copy',
  'download',
  'external-link',
  'folder',
  'globe',
  'key-round',
  'laptop',
  'lock',
  'plus',
  'refresh-cw',
  'settings',
  'smartphone',
  'tablet',
  'triangle-exclamation-point',
  'unlink',
  'upload',
];
for (const name of WINDOW_SIGNS) if (!nodes.has(name)) throw new Error(`${name} is not a lucide sign`);
writeFileSync(
  join(renderer, 'icons.ts'),
  `// Generated by app/scripts/gen-signs.mjs from lucide ${version}. Do not edit by hand.
// ISC License, see lucide-LICENSE.txt beside this file.

/** The outline of each sign the window draws (24 x 24 view box, drawn with a line, never filled). */
export const ICONS = {
${WINDOW_SIGNS.map((name) => `  '${name}': '${nodes.get(name).map(outline).join('')}',`).join('\n')}
} as const;

export type IconName = keyof typeof ICONS;
`,
);
writeFileSync(join(renderer, 'lucide-LICENSE.txt'), `${license}\n`);
console.log(`wrote ${WINDOW_SIGNS.length} signs for the window of AuthDeck Agent`);

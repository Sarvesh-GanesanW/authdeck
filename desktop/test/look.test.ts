import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { COLORWAYS } from '../../app/src/theme/colorways.ts';
import { SIGNS } from '../../app/src/ui/signs.ts';
import { ICONS } from '../src/renderer/icons.ts';
import { WINDOW_LOOK } from '../src/shared/windowLook.ts';

const styles = readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
const dark = styles.indexOf('@media (prefers-color-scheme: dark)');

/** The variables of the `:root` block that starts after `from`. */
function variables(from: number): Record<string, string> {
  const block = styles.slice(styles.indexOf(':root {', from), styles.indexOf('}', styles.indexOf(':root {', from)));
  return Object.fromEntries([...block.matchAll(/--([a-z0-9-]+):\s*(#[0-9A-Fa-f]{6});/g)].map((m) => [m[1]!, m[2]!.toUpperCase()]));
}

describe("the window's look", () => {
  for (const [scheme, set, from] of [['light', COLORWAYS.paper, 0], ['dark', COLORWAYS.graphite, dark]] as const) {
    it(`draws the ${scheme} window in the colours of the app's ${set.name}`, () => {
      const wanted: Record<string, string> = {
        bg: set.page, dot: set.dot, card: set.card, soft: set.soft, sel: set.sel,
        ink: set.text, ink2: set.textDim, ink3: set.textFaint,
        line: set.line, line2: set.lineStrong, pen: set.pen, quiet: set.lineQuiet,
        act: set.primary.fill, onact: set.primary.ink,
        going: set.going, ok: set.ok, 'ok-tint': set.okTint, warn: set.warn, 'warn-tint': set.warnTint, red: set.danger, 'red-tint': set.dangerTint,
        way: set.art.way, g0: set.art.hills[0], g1: set.art.hills[1], g2: set.art.hills[2], g3: set.art.hills[3], gl: set.art.line,
      };
      const found = variables(from);
      for (const [name, colour] of Object.entries(wanted)) assert.equal(found[name], colour.toUpperCase(), `--${name}`);
    });
  }

  it('opens on the same paper and ink the page is drawn with', () => {
    assert.deepEqual(WINDOW_LOOK.light, { paper: COLORWAYS.paper.page, ink: COLORWAYS.paper.text });
    assert.deepEqual(WINDOW_LOOK.dark, { paper: COLORWAYS.graphite.page, ink: COLORWAYS.graphite.text });
    assert.deepEqual(WINDOW_LOOK.tide, { paper: COLORWAYS.tide.page, ink: COLORWAYS.tide.text });
  });

  it('draws its signs from the same set as the app', () => {
    for (const [name, outline] of Object.entries(ICONS)) assert.equal(outline, SIGNS[name as keyof typeof SIGNS], `${name}: run "npm run signs" in app/`);
  });
});

/**
 * Every word can be read on what it lies on (4.5 to 1), and every sign, dot and line that says
 * something stands out from it (3 to 1), in all three colour schemes and on all five tones of a key.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CAP_COLORS, COLORWAY_LIST, COLORWAYS, type Colorway } from '../src/theme/colorways';

type Rgb = [number, number, number];

function rgb(hex: string): Rgb {
  assert.match(hex, /^#[0-9A-F]{6}$/i, `${hex} is not a plain colour`);
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

function luminance(color: Rgb): number {
  const [r, g, b] = color.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** `over` laid on `under` with an opacity. */
const blend = (over: Rgb, under: Rgb, alpha: number): Rgb => over.map((v, i) => v * alpha + under[i]! * (1 - alpha)) as Rgb;

function readable(cw: Colorway, what: string, ink: string, paper: string | Rgb, least: number) {
  const r = ratio(rgb(ink), typeof paper === 'string' ? rgb(paper) : paper);
  assert.ok(r >= least, `${cw.name}: ${what} has ${r.toFixed(2)} to 1, needs ${least}`);
}

describe('colour schemes', () => {
  it('keep the ids that are saved on devices, and start with Paper', () => {
    assert.deepEqual(COLORWAY_LIST.map((c) => c.id), ['paper', 'graphite', 'tide']);
    assert.deepEqual(COLORWAY_LIST.map((c) => c.name), ['Paper', 'Ink', 'Tide']);
    for (const cw of COLORWAY_LIST) assert.equal(COLORWAYS[cw.id], cw);
    assert.deepEqual(CAP_COLORS, ['alpha', 'mod', 'a', 'b', 'c']);
  });

  for (const cw of COLORWAY_LIST) {
    describe(cw.name, () => {
      it('has readable words on every kind of paper', () => {
        const papers = { page: cw.page, card: cw.card, soft: cw.soft, sel: cw.sel, tint: cw.tint };
        for (const [name, paper] of Object.entries(papers)) {
          readable(cw, `text on ${name}`, cw.text, paper, 4.5);
          readable(cw, `dim text on ${name}`, cw.textDim, paper, 4.5);
          if (name !== 'tint') readable(cw, `faint text on ${name}`, cw.textFaint, paper, 4.5);
        }
        for (const [name, paper] of Object.entries({ page: cw.page, card: cw.card, soft: cw.soft })) {
          for (const [what, ink] of Object.entries({ link: cw.link, ok: cw.ok, warn: cw.warn, danger: cw.danger })) {
            readable(cw, `${what} on ${name}`, ink, paper, 4.5);
          }
        }
      });

      it('has readable words on its tints, buttons and messages', () => {
        for (const [what, ink, paper] of [
          ['warn on its tint', cw.warn, cw.warnTint],
          ['danger on its tint', cw.danger, cw.dangerTint],
          ['ok on its tint', cw.ok, cw.okTint],
          ['text on the copper tint', cw.text, cw.warnTint],
          ['text on the red tint', cw.text, cw.dangerTint],
          ['text on the green tint', cw.text, cw.okTint],
          ['dim text on the copper tint', cw.textDim, cw.warnTint],
          ['dim text on the red tint', cw.textDim, cw.dangerTint],
          ['main button', cw.primary.ink, cw.primary.fill],
          ['button', cw.control.ink, cw.control.fill],
          ['button that destroys', cw.destroy.ink, cw.destroy.fill],
          ['message', cw.message.ink, cw.message.fill],
          ['quiet line of a message', cw.message.dim, cw.message.fill],
          ['link in a message', cw.message.link, cw.message.fill],
          ['done in a message', cw.message.ok, cw.message.fill],
          ['mistake in a message', cw.message.danger, cw.message.fill],
        ] as const) {
          readable(cw, what, ink, paper, 4.5);
        }
      });

      it('has readable keys in every tone, also while the computer is away', () => {
        for (const cap of CAP_COLORS) {
          const tone = cw.caps[cap];
          readable(cw, `label on ${tone.name}`, tone.ink, tone.fill, 4.5);
          readable(cw, `second line on ${tone.name}`, tone.sub, tone.fill, 4.5);
          for (const [what, ink] of Object.entries({ 'running line': cw.link, 'green dot': cw.ok, 'red dot': cw.danger, 'copper time': cw.warn })) {
            readable(cw, `${what} on ${tone.name}`, ink, tone.fill, 3);
          }
          // An offline key has pale paper laid over it, 65 in 100 (offFill in ui/Keycap).
          readable(cw, `offline label on ${tone.name}`, cw.textFaint, blend(rgb(cw.soft), rgb(tone.fill), 0xa6 / 255), 4.5);
          // The outline carries the shape of the key.
          readable(cw, `line around ${tone.name}`, tone.line, cw.page, 3);
        }
      });

      it('has lines that show where a control is, and the ring of the keyboard', () => {
        readable(cw, 'line of a control', cw.lineStrong, cw.card, 3);
        readable(cw, 'line of a control on the page', cw.lineStrong, cw.page, 3);
        readable(cw, 'line of something under way', cw.going, cw.card, 3);
        readable(cw, 'line of something under way on the page', cw.going, cw.page, 3);
        readable(cw, 'ring', cw.ring, cw.page, 3);
        readable(cw, 'ring on a sheet', cw.ring, cw.card, 3);
      });
    });
  }
});

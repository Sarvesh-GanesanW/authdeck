import { signOfOldName } from './oldSigns';
import { type GlyphName, SIGNS } from './signs';

export function isGlyphName(name: string): name is GlyphName {
  return Object.prototype.hasOwnProperty.call(SIGNS, name);
}

/** Turns any saved icon name, from this version or an older one, into a sign; a plain box for one nobody knows. */
export function resolveGlyph(name: string): GlyphName {
  if (isGlyphName(name)) return name;
  const old = signOfOldName(name);
  if (old) return old;
  // The first set wrote its names like "GitBranch"; most mean the sign of the same name.
  const kebab = name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .toLowerCase();
  // The pixel set had filled twins of its signs; here there is one of each.
  const plain = kebab.replace(/-(solid|glyph)$/, '');
  if (isGlyphName(plain)) return plain;
  return signOfOldName(plain) ?? 'box';
}

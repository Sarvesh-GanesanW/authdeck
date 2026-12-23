/** Names as they travel during a join. On its own, so a reader that only checks files needs nothing that opens them. */
/** Characters of a name shown on the other device during a join. */
export const MAX_JOIN_NAME_LENGTH = 64;
/**
 * Characters a name must not hold, dropped: controls (Cc), format characters (Cf,
 * which include the bidi controls), the object replacement character, the blank-looking letters
 * (U+2800, U+3164, U+115F, U+1160, U+FFA0) and the default-ignorable code points, so two names
 * that look alike are the same text. Written as ranges: not every JavaScript engine the app runs
 * on has Unicode property escapes.
 */
const UNSAFE_NAME_CHARS = new RegExp(
  '[' +
    [
      '\\u0000-\\u001f\\u007f-\\u009f', // Cc
      '\\u00ad\\u034f\\u061c\\u115f\\u1160\\u17b4\\u17b5\\u180b-\\u180f\\u3164\\ufe00-\\ufe0f\\uffa0\\ufff0-\\ufff8\\ufffc\\u2800', // ignorables and blanks
      '\\u0600-\\u0605\\u06dd\\u070f\\u0890\\u0891\\u08e2\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u206f\\ufeff\\ufff9-\\ufffb', // Cf
      '\\u{110bd}\\u{110cd}\\u{13430}-\\u{1343f}\\u{1bca0}-\\u{1bca3}\\u{1d173}-\\u{1d17a}\\u{e0000}-\\u{e0fff}', // Cf and ignorables beyond the BMP
    ].join('') +
    ']',
  'gu',
);

/**
 * Names travel in plain text during a join, because no key exists yet, and are covered by the
 * code. Both devices clean them the same way before sending: controls removed, whitespace
 * collapsed, capped by characters. A relay that changes a name changes the code.
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function cleanJoinName(value: string): string {
  // A lone surrogate encodes as U+FFFD, so two different names could give one code: drop them.
  // Whitespace first (tabs and line breaks become spaces), then invisible characters go entirely.
  const cleaned = value.replace(LONE_SURROGATE, '').replace(/\s+/g, ' ').replace(UNSAFE_NAME_CHARS, '').replace(/\s+/g, ' ').trim();
  return Array.from(cleaned).slice(0, MAX_JOIN_NAME_LENGTH).join('').trim();
}

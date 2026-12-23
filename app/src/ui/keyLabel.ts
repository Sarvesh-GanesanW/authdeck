/**
 * Lays out a key's label for the room on its plate. Labels are set in Geist Medium, and the width of
 * each of its characters is kept here, so the lines can be worked out instead of left to the text
 * engine, which breaks a word that doesn't fit in the middle ("Comma / nd").
 *
 * Lines break only at spaces. When the words don't fit, the text shrinks, down to MIN_SCALE;
 * whatever still doesn't fit ends in an ellipsis.
 */

/** Advances of Geist Medium from the space to the tilde, in thousandths of an em (from its hmtx table). */
// prettier-ignore
const ADVANCES = [
  243, 228, 361, 515, 643, 810, 649, 186, 290, 290, 427, 562, 213, 418, 213, 494,
  673, 406, 630, 625, 629, 641, 604, 531, 624, 606, 302, 302, 546, 544, 546, 570,
  925, 689, 688, 713, 701, 609, 595, 713, 716, 280, 607, 656, 583, 890, 745, 751,
  657, 745, 680, 654, 568, 694, 688, 968, 633, 594, 561, 361, 470, 361, 438, 558,
  258, 565, 608, 563, 608, 576, 412, 607, 591, 256, 284, 609, 282, 885, 591, 588,
  608, 608, 394, 537, 410, 586, 560, 829, 607, 553, 552, 395, 274, 395, 523,
];
const ELLIPSIS = '…';
const ELLIPSIS_ADVANCE = 612;
/** A letter the table lacks: an accented or other alphabet's letter. */
const OTHER_ADVANCE = 720;
/** Ideographs, kana and emoji take about a full em. */
const WIDE_ADVANCE = 1000;

/** How wide `text` is in Geist Medium at `size`. Kerning only makes it narrower. */
export function textWidth(text: string, size: number): number {
  let total = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    total += ADVANCES[code - 32] ?? (char === ELLIPSIS ? ELLIPSIS_ADVANCE : code >= 0x2e80 ? WIDE_ADVANCE : OTHER_ADVANCE);
  }
  return (total * size) / 1000;
}

/** Smallest the label may shrink to, against its normal size. */
export const MIN_LABEL_SCALE = 0.8;

export interface LabelRoom {
  /** Width the text may use, in dp. */
  width: number;
  /** Height the text may use, in dp. */
  height: number;
  /** Normal font size; the line height is 1.2 times it. */
  fontSize: number;
  /** At most this many lines, room permitting. */
  maxLines: number;
}

export interface FittedLabel {
  fontSize: number;
  lineHeight: number;
  lines: string[];
}

export function lineHeightFor(fontSize: number): number {
  return Math.round(fontSize * 1.2);
}

type Fits = (line: string) => boolean;

function fitsIn(width: number, fontSize: number): Fits {
  return (line) => textWidth(line, fontSize) <= width + 0.5;
}

/** Greedy wrap at spaces; null when a word is longer than a line or more than `maxLines` are needed. */
function wrapWhole(words: string[], fits: Fits, maxLines: number): string[] | null {
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (!fits(word)) return null;
    if (!line) line = word;
    else if (fits(`${line} ${word}`)) line += ` ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.length <= maxLines ? lines : null;
}

function cut(text: string, fits: Fits): string {
  if (fits(text)) return text;
  const chars = [...text];
  while (chars.length > 1 && !fits(`${chars.join('').trimEnd()}${ELLIPSIS}`)) chars.pop();
  return `${chars.join('').trimEnd()}${ELLIPSIS}`;
}

/** At the smallest size: whole words where they fit, an ellipsis where they don't. */
function wrapTruncated(words: string[], fits: Fits, maxLines: number): string[] {
  const lines: string[] = [];
  let i = 0;
  while (i < words.length && lines.length < maxLines) {
    const last = lines.length === maxLines - 1;
    let line = words[i]!;
    i++;
    while (i < words.length && fits(`${line} ${words[i]}`)) {
      line += ` ${words[i]}`;
      i++;
    }
    const more = i < words.length;
    if (last && more) line = cut(`${line} ${words.slice(i).join(' ')}`, fits);
    else line = cut(line, fits);
    lines.push(line);
  }
  return lines;
}

export function fitLabel(label: string, room: LabelRoom): FittedLabel {
  const words = label.trim().split(/\s+/).filter(Boolean);
  const smallest = Math.max(1, Math.round(room.fontSize * MIN_LABEL_SCALE));
  const linesAt = (size: number) => Math.max(1, Math.min(room.maxLines, Math.floor(room.height / lineHeightFor(size))));
  for (let size = room.fontSize; size >= smallest; size--) {
    const lines = wrapWhole(words, fitsIn(room.width, size), linesAt(size));
    if (lines) return { fontSize: size, lineHeight: lineHeightFor(size), lines };
  }
  return {
    fontSize: smallest,
    lineHeight: lineHeightFor(smallest),
    lines: wrapTruncated(words, fitsIn(room.width, smallest), linesAt(smallest)),
  };
}

export interface FaceRoom {
  /** Width the text may use, in dp. */
  width: number;
  /** Height of the plate inside its padding, in dp: icon, gap and label share it. */
  height: number;
  /** Height the icon takes; 0 for a key without one. */
  iconHeight: number;
  /** Space kept between the icon and the label. */
  gap: number;
  /** Normal font size of the label. */
  fontSize: number;
  /** The system's font scale: text draws this much larger than its size, the icon doesn't. */
  fontScale?: number;
}

export interface FaceLayout {
  /** False on a key too small for its icon and a two-line label: the label is shown alone, centred. */
  showIcon: boolean;
  label: FittedLabel | null;
}

/**
 * Icon and label for a key's plate. A key whose face can't hold the icon above two lines of
 * the label at its smallest size drops the icon, so its label is read in full instead of cut to a
 * few letters. A key without a label always keeps its icon: then the icon is its meaning.
 */
export function layoutKeyFace(label: string, room: FaceRoom): FaceLayout {
  if (!label.trim()) return { showIcon: true, label: null };
  // The label is fitted in unscaled units, so its room shrinks by the font scale.
  const scale = room.fontScale && room.fontScale > 0 ? room.fontScale : 1;
  const twoSmallLines = 2 * lineHeightFor(Math.round(room.fontSize * MIN_LABEL_SCALE));
  const belowIcon = (room.height - room.iconHeight - room.gap) / scale;
  const showIcon = room.iconHeight === 0 || belowIcon >= twoSmallLines;
  const height = showIcon ? belowIcon : room.height / scale;
  return { showIcon, label: fitLabel(label, { width: room.width / scale, height, fontSize: room.fontSize, maxLines: 2 }) };
}

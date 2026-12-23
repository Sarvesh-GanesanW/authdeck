/**
 * Colorways: every colour the app draws with. Paper, ink, and a few flat colours with one job each:
 * blue carries, amber asks, green is done, red only for danger and mistakes.
 * Keys pick one of five tones; the rest of the app uses the paper and ink tokens.
 */

export type CapColor = 'alpha' | 'mod' | 'a' | 'b' | 'c';
export const CAP_COLORS: CapColor[] = ['alpha', 'mod', 'a', 'b', 'c'];

/** A flat plate: its paper, the line around it (also the colour of its hard edge), and what is written on it. */
export interface PlateTone {
  fill: string;
  line: string;
  ink: string;
}

export interface CapTone extends PlateTone {
  /** Swatch name shown to the user (e.g. "Amber"). */
  name: string;
  /** The quieter second line on a key. */
  sub: string;
}

export type ColorwayId = 'graphite' | 'paper' | 'tide';

export interface Colorway {
  id: ColorwayId;
  name: string;
  about: string;
  dark: boolean;

  /** The page itself, and the fine dots on it where things lie on it. */
  page: string;
  dot: string;
  /** Sheets, panels, fields, menus. */
  card: string;
  /** Quiet areas inside a sheet, and anything switched off. */
  soft: string;
  /** What the pointer or a finger rests on. */
  sel: string;
  /** Behind an open sheet. */
  veil: string;

  text: string;
  textDim: string;
  textFaint: string;

  /** Lines between rows. */
  line: string;
  /** Lines around controls. */
  lineStrong: string;
  /** Lines around things switched off, and dashed empty places. */
  lineQuiet: string;
  /** Lines around plates and sheets, and their hard edge. */
  pen: string;

  /** The one filled button of a view. */
  primary: PlateTone;
  /** Every other button. */
  control: PlateTone;
  /** The button that destroys something. */
  destroy: PlateTone;
  /** Chosen things: a tab, an option, a row. */
  tint: string;
  /** Links and signs that carry the blue; the line around a key that runs. */
  link: string;
  /** The ring of the keyboard, a field being written in, the edge of a chart. */
  blue: string;

  ok: string;
  okTint: string;
  warn: string;
  warnTint: string;
  danger: string;
  dangerTint: string;
  /** The hard edge of a field with a mistake in it. */
  dangerEdge: string;

  /** Messages lie on the opposite of the page. */
  message: { fill: string; ink: string; dim: string; link: string; ok: string; danger: string };

  /** The three visible sides of the plates in pictures. */
  art: { top: string; sheet: string; side: string };

  caps: Record<CapColor, CapTone>;
}

const INK = '#1B2530';

const paper: Colorway = {
  id: 'paper',
  name: 'Paper',
  about: 'Warm paper with ink.',
  dark: false,
  page: '#F5F2EB',
  dot: '#D6CFBF',
  card: '#FFFFFF',
  soft: '#FAF8F3',
  sel: '#EBE6DA',
  veil: 'rgba(236,231,220,0.8)',
  text: INK,
  textDim: '#46525E',
  textFaint: '#58616B',
  line: '#DFD9CC',
  lineStrong: INK,
  lineQuiet: '#CDC5B4',
  pen: INK,
  primary: { fill: '#6ABEEA', line: INK, ink: INK },
  control: { fill: '#FFFFFF', line: INK, ink: INK },
  destroy: { fill: '#EE9C8A', line: INK, ink: INK },
  tint: '#D6ECF8',
  link: '#026AA3',
  blue: '#037DBF',
  ok: '#276B32',
  okTint: '#CFE6CE',
  warn: '#754C00',
  warnTint: '#FDE7B5',
  danger: '#A62F1E',
  dangerTint: '#F9D5CC',
  dangerEdge: '#EE9C8A',
  message: { fill: INK, ink: '#F5F2EB', dim: '#BFC7CF', link: '#8ACDF0', ok: '#8FD699', danger: '#FF9D8A' },
  art: { top: '#FFFFFF', sheet: '#E7E1D4', side: INK },
  caps: {
    alpha: { name: 'White', fill: '#FFFFFF', line: INK, ink: INK, sub: '#46525E' },
    mod: { name: 'Sand', fill: '#E7E1D4', line: INK, ink: INK, sub: '#46525E' },
    a: { name: 'Amber', fill: '#FCDD9A', line: INK, ink: INK, sub: '#46525E' },
    b: { name: 'Green', fill: '#CFE6CE', line: INK, ink: INK, sub: '#46525E' },
    c: { name: 'Blue', fill: '#A6D7F2', line: INK, ink: INK, sub: '#3B4854' },
  },
};

const NIGHT_LINE = '#8598AB';
const NIGHT_INK = '#F1EEE6';

const graphite: Colorway = {
  id: 'graphite',
  name: 'Ink',
  about: 'Dark and calm next to a monitor.',
  dark: true,
  page: '#111922',
  dot: '#263341',
  card: '#19232E',
  soft: '#151E28',
  sel: '#233140',
  veil: 'rgba(10,15,21,0.8)',
  text: NIGHT_INK,
  textDim: '#BFC7CF',
  textFaint: '#ADB9C5',
  line: '#2B3947',
  lineStrong: '#64768A',
  lineQuiet: '#3F5062',
  pen: NIGHT_LINE,
  primary: { fill: '#6ABEEA', line: NIGHT_LINE, ink: '#111922' },
  control: { fill: '#19232E', line: '#64768A', ink: NIGHT_INK },
  destroy: { fill: '#B9503D', line: NIGHT_LINE, ink: '#FFFFFF' },
  tint: '#1F3D52',
  link: '#8ACDF0',
  blue: '#6ABEEA',
  ok: '#8FD699',
  okTint: '#24452D',
  warn: '#FFD27A',
  warnTint: '#3A2F16',
  danger: '#FF9D8A',
  dangerTint: '#46231F',
  dangerEdge: '#B9503D',
  message: { fill: '#F1EEE6', ink: INK, dim: '#46525E', link: '#026AA3', ok: '#2C7638', danger: '#A62F1E' },
  art: { top: '#22303E', sheet: '#2C3B4B', side: '#0B1118' },
  caps: {
    alpha: { name: 'Slate', fill: '#22303E', line: NIGHT_LINE, ink: NIGHT_INK, sub: '#BFC7CF' },
    mod: { name: 'Sand', fill: '#454238', line: NIGHT_LINE, ink: NIGHT_INK, sub: '#D3D2CB' },
    a: { name: 'Amber', fill: '#5A4413', line: NIGHT_LINE, ink: NIGHT_INK, sub: '#DAD3C2' },
    b: { name: 'Green', fill: '#24452D', line: NIGHT_LINE, ink: NIGHT_INK, sub: '#C6D3C9' },
    c: { name: 'Blue', fill: '#1F4A66', line: NIGHT_LINE, ink: NIGHT_INK, sub: '#C6D2DB' },
  },
};

const SEA_INK = '#14293B';

const tide: Colorway = {
  id: 'tide',
  name: 'Tide',
  about: 'Pale blue paper with ink.',
  dark: false,
  page: '#DDECF5',
  dot: '#AFCBDD',
  card: '#FFFFFF',
  soft: '#EFF6FA',
  sel: '#CDE2EF',
  veil: 'rgba(205,224,236,0.8)',
  text: SEA_INK,
  textDim: '#3C5264',
  textFaint: '#4B6071',
  line: '#C9DCE8',
  lineStrong: SEA_INK,
  lineQuiet: '#A3BFD1',
  pen: SEA_INK,
  primary: { fill: '#6ABEEA', line: SEA_INK, ink: SEA_INK },
  control: { fill: '#FFFFFF', line: SEA_INK, ink: SEA_INK },
  destroy: { fill: '#EE9C8A', line: SEA_INK, ink: SEA_INK },
  tint: '#C5E3F4',
  link: '#025D8F',
  blue: '#0373B0',
  ok: '#256A31',
  okTint: '#CBE6CF',
  warn: '#6B4500',
  warnTint: '#FCE5B0',
  danger: '#A02C1B',
  dangerTint: '#F9D5CC',
  dangerEdge: '#EE9C8A',
  message: { fill: SEA_INK, ink: '#F1F7FA', dim: '#BCCBD6', link: '#8ACDF0', ok: '#8FD699', danger: '#FF9D8A' },
  art: { top: '#FFFFFF', sheet: '#C5E3F4', side: SEA_INK },
  caps: {
    alpha: { name: 'White', fill: '#FFFFFF', line: SEA_INK, ink: SEA_INK, sub: '#3C5264' },
    mod: { name: 'Sand', fill: '#EBE4D3', line: SEA_INK, ink: SEA_INK, sub: '#3C5264' },
    a: { name: 'Amber', fill: '#FCDD9A', line: SEA_INK, ink: SEA_INK, sub: '#3C5264' },
    b: { name: 'Green', fill: '#C6E5CB', line: SEA_INK, ink: SEA_INK, sub: '#3C5264' },
    c: { name: 'Blue', fill: '#8FCDEF', line: SEA_INK, ink: SEA_INK, sub: '#2E4456' },
  },
};

export const COLORWAYS: Record<ColorwayId, Colorway> = { graphite, paper, tide };
export const COLORWAY_LIST: Colorway[] = [paper, graphite, tide];

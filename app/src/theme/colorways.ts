/**
 * Colorways: every colour the app draws with, the survey-map colours of Groundwork: cool paper with
 * pine ink, evergreen for the one thing to do, copper where something waits for an answer, brick for
 * danger and green for done. Keys pick one of five tones; the rest of the app uses these tokens.
 */

export type CapColor = 'alpha' | 'mod' | 'a' | 'b' | 'c';
export const CAP_COLORS: CapColor[] = ['alpha', 'mod', 'a', 'b', 'c'];

/** A flat plate: its paper, the line around it, and what is written on it. */
export interface PlateTone {
  fill: string;
  line: string;
  ink: string;
}

export interface CapTone extends PlateTone {
  /** Swatch name shown to the user (e.g. "Copper"). */
  name: string;
  /** The quieter second line on a key. */
  sub: string;
}

/** How much of an offline key is pale paper; the rest is a breath of its own colour. */
const PALE_SHARE = 0.65;

/** The plate of a key while its computer is away. */
export function paleTone(tone: Pick<PlateTone, 'fill' | 'line'>, cw: Pick<Colorway, 'soft' | 'lineQuiet'>): { fill: string; line: string } {
  const [paper, own] = [cw.soft, tone.fill].map((c) => Number.parseInt(c.slice(1), 16)) as [number, number];
  let mixed = 0;
  for (const shift of [16, 8, 0]) {
    mixed |= Math.round(((paper >> shift) & 255) * PALE_SHARE + ((own >> shift) & 255) * (1 - PALE_SHARE)) << shift;
  }
  return { fill: `#${mixed.toString(16).padStart(6, '0')}`, line: cw.lineQuiet };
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
  /** The outer line of what lifts (menus, boxes, panels), and of a chosen key. */
  pen: string;

  /** The one filled button of a view. */
  primary: PlateTone;
  /** Every other button. */
  control: PlateTone;
  /** The button that destroys something. */
  destroy: PlateTone;
  /** Chosen things: a tab, an option, a row. */
  tint: string;
  /** Links, and the line that walks around a running key. */
  link: string;
  /** The ring of the keyboard and of a field being written in. */
  ring: string;

  /** The thin line of something under way: sand, deep enough to be seen on a card. */
  going: string;
  ok: string;
  okTint: string;
  warn: string;
  warnTint: string;
  danger: string;
  dangerTint: string;
  /** Messages lie on the opposite of the page. */
  message: { fill: string; ink: string; dim: string; link: string; ok: string; danger: string };

  /** The drawings: a hill's rings from the outside in, their line, the way across and its finished flag. */
  art: { hills: [string, string, string, string]; line: string; way: string; done: string };

  caps: Record<CapColor, CapTone>;
}

const INK = '#14231C';
const INK_2 = '#42534A';
/** The line around a key and a control: dark enough to show where it is, thin enough to stay quiet. */
const RULE = '#6B8175';

const paper: Colorway = {
  id: 'paper',
  name: 'Paper',
  about: 'Cool paper with pine ink.',
  dark: false,
  page: '#F4F6F2',
  dot: '#CBD5CB',
  card: '#FFFFFF',
  soft: '#F9FAF7',
  sel: '#E7ECE5',
  veil: 'rgba(226,233,225,0.84)',
  text: INK,
  textDim: INK_2,
  textFaint: '#596A61',
  line: '#DEE4DB',
  lineStrong: RULE,
  lineQuiet: '#C3CEC5',
  pen: '#2F4A3E',
  primary: { fill: '#14533F', line: '#14533F', ink: '#FFFFFF' },
  control: { fill: '#FFFFFF', line: RULE, ink: INK },
  destroy: { fill: '#A8361F', line: '#A8361F', ink: '#FFFFFF' },
  tint: '#E0EBE3',
  link: '#0F6148',
  ring: '#14533F',
  going: '#94762F',
  ok: '#226846',
  okTint: '#D3E6D8',
  warn: '#7A4315',
  warnTint: '#F5E6D6',
  danger: '#A2321D',
  dangerTint: '#F7DFD7',
  message: { fill: INK, ink: '#F4F6F2', dim: '#BAC8C0', link: '#A5DDBF', ok: '#8FD3AF', danger: '#F2A08C' },
  art: { hills: ['#F0F5EF', '#E1ECE3', '#CEE1D3', '#B6D2C0'], line: '#6E9480', way: '#B4532A', done: '#2F8159' },
  caps: {
    alpha: { name: 'White', fill: '#FFFFFF', line: RULE, ink: INK, sub: INK_2 },
    mod: { name: 'Sand', fill: '#EDE6D6', line: RULE, ink: INK, sub: INK_2 },
    a: { name: 'Copper', fill: '#F3DFCB', line: RULE, ink: INK, sub: INK_2 },
    b: { name: 'Green', fill: '#D3E6D8', line: RULE, ink: INK, sub: INK_2 },
    c: { name: 'Blue', fill: '#D2E5EC', line: RULE, ink: INK, sub: INK_2 },
  },
};

const NIGHT_INK = '#EAF1EC';
const NIGHT_INK_2 = '#BAC8C0';
const NIGHT_RULE = '#5D7468';

const graphite: Colorway = {
  id: 'graphite',
  name: 'Ink',
  about: 'Dark and calm next to a monitor.',
  dark: true,
  page: '#0F1713',
  dot: '#24332B',
  card: '#16211B',
  soft: '#131C17',
  sel: '#203029',
  veil: 'rgba(7,12,10,0.82)',
  text: NIGHT_INK,
  textDim: NIGHT_INK_2,
  textFaint: '#9FB0A7',
  line: '#25342C',
  lineStrong: NIGHT_RULE,
  lineQuiet: '#3B4E45',
  pen: '#7F978B',
  primary: { fill: '#7FCBA4', line: '#7FCBA4', ink: '#0D2018' },
  control: { fill: '#16211B', line: NIGHT_RULE, ink: NIGHT_INK },
  destroy: { fill: '#D5745D', line: '#D5745D', ink: '#1C0B06' },
  tint: '#1F3C30',
  link: '#8FD3B3',
  ring: '#7FCBA4',
  going: '#CDB675',
  ok: '#8FD3AF',
  okTint: '#214736',
  warn: '#F0BB8E',
  warnTint: '#3B2A1B',
  danger: '#F2A08C',
  dangerTint: '#45251D',
  message: { fill: NIGHT_INK, ink: INK, dim: INK_2, link: '#14533F', ok: '#226846', danger: '#A8361F' },
  art: { hills: ['#17241D', '#1B2C23', '#21372B', '#284435'], line: '#5C8671', way: '#E39A6B', done: '#5FB287' },
  caps: {
    alpha: { name: 'Slate', fill: '#1D2B23', line: NIGHT_RULE, ink: NIGHT_INK, sub: NIGHT_INK_2 },
    mod: { name: 'Sand', fill: '#393526', line: NIGHT_RULE, ink: NIGHT_INK, sub: '#CFCEC2' },
    a: { name: 'Copper', fill: '#46301F', line: NIGHT_RULE, ink: NIGHT_INK, sub: '#D8CCC2' },
    b: { name: 'Green', fill: '#214736', line: NIGHT_RULE, ink: NIGHT_INK, sub: '#C3D5CA' },
    c: { name: 'Blue', fill: '#1B3A48', line: NIGHT_RULE, ink: NIGHT_INK, sub: '#C2D3DA' },
  },
};

const SEA_INK = '#132227';
const SEA_INK_2 = '#405257';
const SEA_RULE = '#5F7880';

const tide: Colorway = {
  id: 'tide',
  name: 'Tide',
  about: 'Pale blue paper with ink.',
  dark: false,
  page: '#DEEBF0',
  dot: '#B4CBD3',
  card: '#FFFFFF',
  soft: '#F2F7F9',
  sel: '#D8E7ED',
  veil: 'rgba(212,229,236,0.84)',
  text: SEA_INK,
  textDim: SEA_INK_2,
  textFaint: '#4D5F65',
  line: '#D2E1E6',
  lineStrong: SEA_RULE,
  lineQuiet: '#B7CBD2',
  pen: '#2B4852',
  primary: { fill: '#024F61', line: '#024F61', ink: '#FFFFFF' },
  control: { fill: '#FFFFFF', line: SEA_RULE, ink: SEA_INK },
  destroy: { fill: '#A8361F', line: '#A8361F', ink: '#FFFFFF' },
  tint: '#CFE3EA',
  link: '#005369',
  ring: '#024F61',
  going: '#94762F',
  ok: '#1F5E40',
  okTint: '#D3E6D8',
  warn: '#723E12',
  warnTint: '#F5E6D6',
  danger: '#98301B',
  dangerTint: '#F7DFD7',
  message: { fill: SEA_INK, ink: '#F2F7F9', dim: '#B8CACF', link: '#9BD6E6', ok: '#8FD3AF', danger: '#F2A08C' },
  art: { hills: ['#EDF5F7', '#D3E7EE', '#C3DCE4', '#AFD0DC'], line: '#5E8C9A', way: '#B4532A', done: '#2F8159' },
  caps: {
    alpha: { name: 'White', fill: '#FFFFFF', line: SEA_RULE, ink: SEA_INK, sub: SEA_INK_2 },
    mod: { name: 'Sand', fill: '#EDE6D6', line: SEA_RULE, ink: SEA_INK, sub: SEA_INK_2 },
    a: { name: 'Copper', fill: '#F3DFCB', line: SEA_RULE, ink: SEA_INK, sub: SEA_INK_2 },
    b: { name: 'Green', fill: '#D3E6D8', line: SEA_RULE, ink: SEA_INK, sub: SEA_INK_2 },
    c: { name: 'Blue', fill: '#C3DEE8', line: SEA_RULE, ink: SEA_INK, sub: '#33454A' },
  },
};

export const COLORWAYS: Record<ColorwayId, Colorway> = { graphite, paper, tide };
export const COLORWAY_LIST: Colorway[] = [paper, graphite, tide];

/** The logo's colours on light and on dark paper, back card first. */
export const LOGO = { onLight: ['#4F8C71', '#0F4A38'], onDark: ['#9CC3AE', '#F6F7F3'] };
/** The frame over the camera's picture, which is the same in every colour scheme. */
export const ON_CAMERA = '#FFFFFF';

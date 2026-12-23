/** Fonts load from assets/fonts so every weight ships with the app (their licence lies beside them). */
export const fontAssets = {
  GeistMono_400Regular: require('../../assets/fonts/GeistMono_400Regular.ttf'),
  GeistMono_500Medium: require('../../assets/fonts/GeistMono_500Medium.ttf'),
  Geist_400Regular: require('../../assets/fonts/Geist_400Regular.ttf'),
  Geist_500Medium: require('../../assets/fonts/Geist_500Medium.ttf'),
};

export type FontWeight = 'regular' | 'medium';

/**
 * Geist Mono for what the app says and for anything read character by character (codes, names of
 * variables, output); Geist for running text and for what people write. Each weight is a real font
 * file, so nothing is synthetically bolded.
 */
export const fonts = {
  mono: { regular: 'GeistMono_400Regular', medium: 'GeistMono_500Medium' },
  sans: { regular: 'Geist_400Regular', medium: 'Geist_500Medium' },
} as const satisfies Record<string, Record<FontWeight, string>>;

export type FontFamily = keyof typeof fonts;

/** Type scale (size / line height). Compact screens use the `compact` set. */
export const typeScale = {
  regular: {
    display: [32, 40],
    title: [22, 29],
    heading: [18, 25],
    /** Page tabs, names of rows, titles of messages. */
    subhead: [15, 21],
    /** Larger running text: pairing steps. */
    lead: [16, 24],
    body: [15, 22],
    label: [14, 20],
    caption: [13, 18],
    mono: [14, 21],
  },
  compact: {
    display: [27, 34],
    title: [20, 27],
    heading: [17, 23],
    subhead: [14, 20],
    lead: [15, 22],
    body: [15, 21],
    label: [14, 19],
    caption: [12.5, 17],
    mono: [13, 19],
  },
} as const;

export type TypeVariant = keyof typeof typeScale.regular;

/** What each step of the scale is set in unless a screen says otherwise. */
export const variantFamily: Record<TypeVariant, FontFamily> = {
  display: 'mono',
  title: 'mono',
  heading: 'mono',
  subhead: 'mono',
  lead: 'sans',
  body: 'sans',
  label: 'sans',
  caption: 'sans',
  mono: 'mono',
};

/** Geist Mono is set a little tighter than it comes, as a share of its size. */
export const MONO_TRACKING = -0.03;

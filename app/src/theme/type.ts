/** Fonts load from assets/fonts so every weight ships with the app (their licence lies beside them). */
export const fontAssets = {
  GeistMono_400Regular: require('../../assets/fonts/GeistMono_400Regular.ttf'),
  GeistMono_500Medium: require('../../assets/fonts/GeistMono_500Medium.ttf'),
  Geist_400Regular: require('../../assets/fonts/Geist_400Regular.ttf'),
  Geist_500Medium: require('../../assets/fonts/Geist_500Medium.ttf'),
};

export type FontWeight = 'regular' | 'medium';

/**
 * Geist for everything the app says and everything people write; Geist Mono only for what a machine
 * reads or what must line up: codes, PINs, commands, paths, variable names, keys of the keyboard,
 * output. Each weight is a real font file, so nothing is synthetically bolded.
 */
export const fonts = {
  mono: { regular: 'GeistMono_400Regular', medium: 'GeistMono_500Medium' },
  sans: { regular: 'Geist_400Regular', medium: 'Geist_500Medium' },
} as const satisfies Record<string, Record<FontWeight, string>>;

export type FontFamily = keyof typeof fonts;

/** Type scale (size / line height). Compact screens use the `compact` set, the computer deck `desk`. */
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
  desk: {
    display: [26, 33],
    title: [17, 24],
    heading: [16, 22],
    subhead: [14, 20],
    lead: [15, 23],
    body: [14, 21],
    label: [13, 19],
    caption: [12.5, 17],
    mono: [13, 19],
  },
} as const;

export type TypeVariant = keyof typeof typeScale.regular;

/** What each step of the scale is set in unless a screen says otherwise. */
export const variantFamily: Record<TypeVariant, FontFamily> = {
  display: 'sans',
  title: 'sans',
  heading: 'sans',
  subhead: 'sans',
  lead: 'sans',
  body: 'sans',
  label: 'sans',
  caption: 'sans',
  mono: 'mono',
};

/** Headings are medium and the rest runs regular. */
export const variantWeight: Record<TypeVariant, FontWeight> = {
  display: 'medium',
  title: 'medium',
  heading: 'medium',
  subhead: 'medium',
  lead: 'regular',
  body: 'regular',
  label: 'regular',
  caption: 'regular',
  mono: 'regular',
};

/** Letters stand a little closer the larger they are set, as a share of the size. */
export const variantTracking: Partial<Record<TypeVariant, number>> = {
  display: -0.022,
  title: -0.018,
  heading: -0.012,
  subhead: -0.006,
};

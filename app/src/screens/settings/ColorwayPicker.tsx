/** Colourway choice with a tiny tray of each set's keys, plus "match system". */
import { View } from 'react-native';

import { haptics } from '../../lib/haptics';
import type { ColorwaySetting } from '../../state/store';
import { CAP_COLORS, COLORWAY_LIST, COLORWAYS, type Colorway } from '../../theme/colorways';
import { Press } from '../../ui/controls';
import { Text } from '../../ui/Text';
import { useColorway, useScreen } from '../../ui/theme';
import { Outline, Plate } from '../../ui/paper';

/** Keys stay key-shaped however wide the swatch is. */
const MINI_KEY = { maxWidth: 26, maxHeight: 26 };
const MINI_EDGE = 2;
const SWATCH_HEIGHT = 76;
/** The outline of the chosen one lies this far outside the preview. */
const RING_GAP = 4;

interface Option {
  value: ColorwaySetting;
  name: string;
  about: string;
  /** Two colourways shown split for "match system". */
  preview: Colorway[];
}

const OPTIONS: Option[] = [
  ...COLORWAY_LIST.map((c) => ({ value: c.id, name: c.name, about: c.about, preview: [c] })),
  { value: 'system', name: 'Match system', about: 'Paper in light mode, Ink in dark mode.', preview: [COLORWAYS.paper, COLORWAYS.graphite] },
];

export function ColorwayPicker({ value, onChange }: { value: ColorwaySetting; onChange: (v: ColorwaySetting) => void }) {
  const { compact, width } = useScreen();
  const columns = compact && width < 520 ? 2 : 4;
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel="Colourway" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
      {OPTIONS.map((o) => (
        <View key={o.value} style={{ width: `${100 / columns - 3}%`, flexGrow: 1 }}>
          <Swatch
            option={o}
            selected={o.value === value}
            onPress={() => {
              if (o.value !== value) haptics.tick();
              onChange(o.value);
            }}
          />
        </View>
      ))}
    </View>
  );
}

function Swatch({ option, selected, onPress }: { option: Option; selected: boolean; onPress: () => void }) {
  const cw = useColorway();
  return (
    <Press
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      accessibilityLabel={`${option.name}. ${option.about}`}
      style={{ gap: 9, padding: RING_GAP + 2 }}
    >
      <View style={{ height: SWATCH_HEIGHT, gap: 4 }}>
        {selected ? <Outline color={cw.pen} gap={RING_GAP} width={1.5} /> : null}
        {option.preview.map((c) => (
          <MiniPlate key={c.id} colorway={c} />
        ))}
      </View>
      <View style={{ gap: 1, paddingHorizontal: 2 }}>
        <Text variant="label" weight="medium">
          {option.name}
        </Text>
        <Text variant="caption" tone="dim" numberOfLines={3}>
          {option.about}
        </Text>
      </View>
    </Press>
  );
}

/** A piece of that colourway's page with one tiny key in each tone. */
function MiniPlate({ colorway }: { colorway: Colorway }) {
  return (
    <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 8, paddingVertical: 4 }}>
      <Plate fill={colorway.page} line={colorway.pen} />
      {CAP_COLORS.map((cap) => (
        <View key={cap} style={{ flex: 1, height: '100%', ...MINI_KEY }}>
          <Plate fill={colorway.caps[cap].fill} line={colorway.caps[cap].line} edge={MINI_EDGE} />
        </View>
      ))}
    </View>
  );
}

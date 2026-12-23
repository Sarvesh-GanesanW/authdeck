/** Small pieces shared by the pairing screen and the computer list in settings. */
import { View } from 'react-native';

import { platformName } from '../../lib/describe';
import type { Platform } from '../../protocol';
import { Plates } from '../../ui/art';
import { Glyph, type GlyphName } from '../../ui/Icon';
import { Plate } from '../../ui/paper';
import { Text } from '../../ui/Text';
import { useColorway } from '../../ui/theme';

const PLATFORM_GLYPH: Record<Platform, GlyphName> = { macos: 'laptop', windows: 'monitor', linux: 'server' };

/** A small plate with a picture of the kind of computer. */
export function OsTile({ platform, size = 44 }: { platform: Platform | null; size?: number }) {
  const cw = useColorway();
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Plate fill={cw.tint} line={cw.lineStrong} />
      <Glyph name={platform ? PLATFORM_GLYPH[platform] : 'monitor'} size={20} color={cw.text} />
    </View>
  );
}

/** "macOS, 192.168.1.24", leaving out what is unknown. */
export function computerDetail(platform: Platform | null, host: string | null): string {
  return [platform ? platformName(platform) : null, host].filter(Boolean).join(', ');
}

/** The AuthDeck mark, a key of paper on blue, and the name. */
export function BrandMark({ large }: { large: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }} accessibilityRole="header" accessibilityLabel="AuthDeck">
      <Plates
        width={large ? 42 : 36}
        plates={[
          { w: 4, d: 4, h: 0.7, z: 0, face: 'blue' },
          { w: 2.6, d: 2.6, h: 0.7, z: 0.7 },
        ]}
      />
      <Text variant="heading">AuthDeck</Text>
    </View>
  );
}

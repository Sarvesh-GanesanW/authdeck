/**
 * The connected computer's name with a status light. Opens the computer switcher. Where the
 * header has no room for the name, the light alone (`dotOnly`).
 */
import { useEffect } from 'react';
import Animated, { useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from 'react-native-reanimated';

import { useLive } from '../../state/live';
import { timings } from '../../theme/motion';
import { Glyph } from '../../ui/Icon';
import { Text } from '../../ui/Text';
import { Dot } from '../../ui/paper';
import { useColorway } from '../../ui/theme';
import { HeaderButton } from './HeaderButton';

const STATUS_WORDS = {
  idle: 'not connected',
  connecting: 'connecting',
  online: 'connected',
  offline: 'offline, reconnecting',
  unauthorized: 'needs pairing again',
} as const;

/** The light breathes for the first quarter of a minute without the computer, long enough to be noticed. Then it rests, and so does the phone. */
const BREATH_MS = 650;
const BREATHS = 12;

export function StatusPill({ name, compact, dotOnly, onPress }: { name: string; compact: boolean; dotOnly?: boolean; onPress: () => void }) {
  const cw = useColorway();
  const status = useLive((s) => s.status);
  const pulse = useSharedValue(1);

  const color = status === 'online' ? cw.ok : status === 'unauthorized' || status === 'offline' ? cw.danger : cw.warn;
  const pulsing = status === 'connecting' || status === 'offline';

  useEffect(() => {
    pulse.value = pulsing
      ? withRepeat(withSequence(withTiming(0.3, { duration: BREATH_MS }), withTiming(1, { duration: BREATH_MS })), BREATHS)
      : withTiming(1, timings.fade);
  }, [pulsing, pulse]);
  const light = useAnimatedStyle(() => ({ opacity: pulse.value }));

  const lamp = (
    <Animated.View style={light}>
      <Dot color={color} />
    </Animated.View>
  );
  const spoken = `${name}, ${STATUS_WORDS[status]}. Switch computer`;
  if (dotOnly) {
    return (
      <HeaderButton label={name} compact={compact} iconOnly onPress={onPress} accessibilityLabel={spoken}>
        {lamp}
      </HeaderButton>
    );
  }
  return (
    <HeaderButton
      label={name}
      compact={compact}
      shrink
      onPress={onPress}
      accessibilityLabel={spoken}
    >
      {lamp}
      <Text variant="subhead" numberOfLines={1} style={{ flexShrink: 1 }}>
        {name}
      </Text>
      <Glyph name="chevron-down" size={16} color={cw.textDim} />
    </HeaderButton>
  );
}

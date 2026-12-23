/**
 * Header controls. They all share one height so the bar reads as a single row; most are plain signs
 * and words on the paper, and only what starts or ends editing has a plate.
 */
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Press, PressPlate, TOUCH } from '../../ui/controls';
import { Glyph, type GlyphName } from '../../ui/Icon';
import { EDGE } from '../../ui/paper';
import { Text } from '../../ui/Text';
import { useColorway } from '../../ui/theme';

export function headerMetrics(compact: boolean) {
  return {
    control: TOUCH,
    /** Between controls. The plain ones carry room of their own inside their touch area. */
    gap: compact ? 6 : 10,
    /** Above and below the row. */
    padY: compact ? 6 : 10,
    margin: compact ? 12 : 20,
    icon: 20,
  };
}

export function HeaderButton({
  label,
  icon,
  onPress,
  compact,
  iconOnly,
  accessibilityLabel,
  children,
  shrink,
}: {
  label: string;
  icon?: GlyphName;
  onPress: () => void;
  compact: boolean;
  /** Only the sign; `label` becomes the accessibility label. */
  iconOnly?: boolean;
  accessibilityLabel?: string;
  /** Custom content instead of the label. */
  children?: ReactNode;
  /** Allow the button to shrink (long computer names on phones). */
  shrink?: boolean;
}) {
  const cw = useColorway();
  const m = headerMetrics(compact);
  return (
    <Press
      onPress={onPress}
      accessibilityLabel={accessibilityLabel ?? label}
      style={{
        height: m.control,
        minWidth: m.control,
        width: iconOnly ? m.control : undefined,
        flexShrink: shrink ? 1 : 0,
        paddingHorizontal: iconOnly ? 0 : 10,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
      }}
    >
      {children ?? (
        <>
          {icon ? <Glyph name={icon} size={m.icon} color={cw.text} /> : null}
          {iconOnly ? null : (
            <Text variant="subhead" numberOfLines={1}>
              {label}
            </Text>
          )}
        </>
      )}
    </Press>
  );
}

/** "Edit" as a plate with a line, "Done" as the filled one, both at header height. */
export function HeaderPlateButton({ label, onPress, filled }: { label: string; onPress: () => void; filled?: boolean }) {
  const cw = useColorway();
  const tone = filled ? cw.primary : cw.control;
  return (
    <PressPlate
      tone={tone}
      edge={filled ? EDGE : 0}
      onPress={onPress}
      accessibilityLabel={label}
      style={{ height: TOUCH, flexShrink: 0 }}
      contentStyle={{ paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' }}
    >
      <Text variant="subhead" color={tone.ink} numberOfLines={1}>
        {label}
      </Text>
    </PressPlate>
  );
}

/** Spacer that pushes the following controls to the right edge; `onWidth` reports the room it takes. */
export function Fill({ onWidth }: { onWidth?: (width: number) => void }) {
  return <View style={{ flex: 1 }} onLayout={onWidth ? (e) => onWidth(e.nativeEvent.layout.width) : undefined} />;
}

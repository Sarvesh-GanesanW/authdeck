/** Building blocks shared by the vault screens: sections, rows, tiles, tags and alerts. */
import type { ReactNode } from 'react';
import { type StyleProp, View, type ViewStyle } from 'react-native';

import { Press, PressPlate } from '../../ui/controls';
import { Sign } from '../../ui/art';
import { Glyph, type GlyphName } from '../../ui/Icon';
import { Text } from '../../ui/Text';
import { useColorway, useScreen } from '../../ui/theme';
import { Dot, EDGE, LINE, Plate } from '../../ui/paper';
import { headerMetrics } from '../deck/HeaderButton';

/** Space between a section's rows, and between its parts. */
export const SECTION_GAP = 10;
const TILE_SIZE = 38;

/** A section (Accounts, Trusted devices, History), with a heading when given a title. */
export function SectionWell({
  title,
  accessory,
  children,
  style,
}: {
  title?: string;
  /** Sits at the right end of the heading row. */
  accessory?: ReactNode;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const cw = useColorway();
  const { compact } = useScreen();
  return (
    <View style={[{ paddingTop: compact ? 12 : 14, paddingHorizontal: compact ? 14 : 18, paddingBottom: compact ? 12 : 14, gap: SECTION_GAP }, style]}>
      <Plate fill={cw.card} line={cw.lineStrong} />
      {title ? <SectionHeading title={title} accessory={accessory} /> : null}
      {children}
    </View>
  );
}

/** A heading inside a section, with an optional accessory on the right. */
export function SectionHeading({ title, accessory, style }: { title: string; accessory?: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 28 }, style]}>
      <Text variant="subhead" family="mono" accessibilityRole="header" style={{ flex: 1 }}>
        {title}
      </Text>
      {accessory}
    </View>
  );
}

export function Hint({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={style}>
      <Text variant="caption" tone="dim">
        {children}
      </Text>
    </View>
  );
}

/** A small plate holding a sign. */
export function Tile({ icon, color }: { icon: GlyphName; color?: string }) {
  const cw = useColorway();
  return (
    <View style={{ width: TILE_SIZE, height: TILE_SIZE, alignItems: 'center', justifyContent: 'center' }}>
      <Plate fill={cw.soft} line={cw.line} />
      <Glyph name={icon} size={20} color={color ?? cw.text} />
    </View>
  );
}

/** A short fact at the end of a row: "6 digits, 30 s". */
export function Tag({ label }: { label: string }) {
  const cw = useColorway();
  return (
    <View style={{ paddingHorizontal: 8, paddingVertical: 3 }}>
      <Plate fill={cw.soft} line={cw.line} />
      <Text variant="caption" tone="dim" numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

interface ItemRowProps {
  icon: GlyphName;
  iconColor?: string;
  title: string;
  titleColor?: string;
  detail?: string;
  /** Cut the detail to this many lines; it wraps freely when not set. */
  detailLines?: number;
  /** A short line in the danger colour under the detail, for something to act on. */
  warning?: string;
  /** Tag, button or anything else at the right end. */
  trailing?: ReactNode;
  /** Makes the whole row a button. */
  onPress?: () => void;
  accessibilityLabel?: string;
}

function ItemRowContent({ icon, iconColor, title, titleColor, detail, detailLines, warning, trailing }: ItemRowProps) {
  const cw = useColorway();
  return (
    <>
      <Tile icon={icon} color={iconColor} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text weight="medium" color={titleColor} numberOfLines={1}>
          {title}
        </Text>
        {detail ? (
          <Text variant="caption" tone="dim" numberOfLines={detailLines}>
            {detail}
          </Text>
        ) : null}
        {warning ? (
          <Text variant="caption" weight="medium" color={cw.danger}>
            {warning}
          </Text>
        ) : null}
      </View>
      {trailing}
    </>
  );
}

/** A row under a thin line; the space above the line comes from the section. */
export function useRowStyle(): ViewStyle {
  const cw = useColorway();
  return {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 54,
    paddingTop: SECTION_GAP,
    borderTopWidth: LINE,
    borderTopColor: cw.line,
  };
}

/** A row with a tile, a title, a detail line and something at the end. */
export function ItemRow(props: ItemRowProps) {
  const style = useRowStyle();
  if (props.onPress) {
    return (
      <Press onPress={props.onPress} accessibilityLabel={props.accessibilityLabel ?? props.title} style={style}>
        <ItemRowContent {...props} />
      </Press>
    );
  }
  return (
    <View style={style}>
      <ItemRowContent {...props} />
    </View>
  );
}

/** A tinted box for things that need attention: a rejected change, a rollback. */
export function Alert({ title, children, tone = 'danger' }: { title: string; children?: ReactNode; tone?: 'danger' | 'warning' }) {
  const cw = useColorway();
  const ink = tone === 'danger' ? cw.danger : cw.warn;
  return (
    <View accessibilityRole="alert" style={{ flexDirection: 'row', gap: 12, padding: 14 }}>
      <Plate fill={tone === 'danger' ? cw.dangerTint : cw.warnTint} line={ink} />
      <Glyph name="triangle-exclamation-point" size={20} color={ink} />
      <View style={{ flex: 1, gap: 4 }}>
        <Text variant="subhead" color={ink}>
          {title}
        </Text>
        {typeof children === 'string' ? (
          <Text variant="caption">
            {children}
          </Text>
        ) : (
          children
        )}
      </View>
    </View>
  );
}

/** A status light and its words: "Chain verified". */
export function StatusLight({ label, color }: { label: string; color: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Dot color={color} />
      <Text variant="caption" weight="medium" color={color}>
        {label}
      </Text>
    </View>
  );
}

/** The filled header button with a sign: "Add account". Same height as the other header buttons. */
export function HeaderAddButton({ label, icon, onPress, compact }: { label: string; icon: GlyphName; onPress: () => void; compact: boolean }) {
  const cw = useColorway();
  const tone = cw.primary;
  const m = headerMetrics(compact);
  return (
    <PressPlate
      tone={tone}
      edge={EDGE}
      onPress={onPress}
      accessibilityLabel={label}
      style={{ height: m.control }}
      contentStyle={{
        paddingHorizontal: compact ? 14 : 18,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
      }}
    >
      <Glyph name={icon} size={m.icon} color={tone.ink} />
      <Text variant="subhead" color={tone.ink} numberOfLines={1}>
        {label}
      </Text>
    </PressPlate>
  );
}

/** A centred message for an empty list or an empty screen. */
export function EmptyNote({ icon, title, children }: { icon: GlyphName; title: string; children?: ReactNode }) {
  return (
    <View style={{ alignItems: 'center', gap: 10, paddingVertical: 24, paddingHorizontal: 12 }}>
      <Sign name={icon} width={104} />
      <Text variant="subhead" center>
        {title}
      </Text>
      {children}
    </View>
  );
}

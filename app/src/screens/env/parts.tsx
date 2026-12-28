/** Pieces the env screens share: set rows, fact tables, variable and member rows, sub-headings. */
import { Children, type ReactNode } from 'react';
import { View } from 'react-native';

import type { EnvChangeView, EnvMemberView } from '../../auth/envContract';
import { GhostButton, IconButton, Press } from '../../ui/controls';
import { Glyph, type GlyphName } from '../../ui/Icon';
import { Well } from '../../ui/Panel';
import { Text } from '../../ui/Text';
import { useColorway } from '../../ui/theme';
import { LINE } from '../../ui/paper';
import { fonts } from '../../theme/type';
import { Tag, Tile, useRowStyle } from '../vault/parts';
import { changeLine, type LineTone, LOADS_CODE_LINE, memberDetail } from './view';

/** GhostButton's small height: rows holding one are this tall inside their padding. */
const SMALL_BUTTON = 44;

export function useLineColor(): (tone: LineTone) => string {
  const cw = useColorway();
  return (tone) => ({ ok: cw.ok, warning: cw.warn, danger: cw.danger, dim: cw.textDim })[tone];
}

/** A row: tile, title, lines under it, something at the end. Pressable when given onPress. */
export function EnvRow({
  icon,
  iconColor,
  title,
  mono,
  lines,
  trailing,
  onPress,
  accessibilityLabel,
  warning,
  action,
}: {
  icon?: GlyphName;
  iconColor?: string;
  title: string;
  /** Set the title in the code face, for variable names. */
  mono?: boolean;
  /** `code` sets a line in the code face, for a variable's value. */
  lines: { text: ReactNode; color?: string; selectable?: boolean; numberOfLines?: number; code?: boolean }[];
  trailing?: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  /** Marks the title with the warning sign (a name that changes how programs start). */
  warning?: boolean;
  /** A button under the lines, inside the row: the one thing to do about it. Not for pressable rows. */
  action?: ReactNode;
}) {
  const cw = useColorway();
  const rowStyle = useRowStyle();
  const content = (
    <>
      {icon ? <Tile icon={icon} color={iconColor} /> : null}
      {/* At least a small button's height, so rows with and without one line up. */}
      <View style={{ flex: 1, minWidth: 0, minHeight: SMALL_BUTTON, justifyContent: 'center', gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          {warning ? <Glyph name="triangle-exclamation-point" size={18} color={cw.warn} /> : null}
          <Text weight="medium" numberOfLines={1} style={[{ flexShrink: 1 }, mono ? { fontFamily: fonts.mono.medium } : null]}>
            {title}
          </Text>
        </View>
        {lines.map((line, i) => (
          <Text key={i} variant="caption" family={line.code ? 'mono' : 'sans'} color={line.color ?? cw.textDim} selectable={line.selectable} numberOfLines={line.numberOfLines}>
            {line.text}
          </Text>
        ))}
        {action ? <View style={{ alignItems: 'flex-start', marginTop: 10 }}>{action}</View> : null}
      </View>
      {trailing}
    </>
  );
  if (onPress) {
    return (
      <Press onPress={onPress} accessibilityLabel={accessibilityLabel ?? title} style={rowStyle}>
        {content}
      </Press>
    );
  }
  return (
    <View style={rowStyle} accessible={!trailing} accessibilityLabel={accessibilityLabel}>
      {content}
    </View>
  );
}

/** A heading inside a sheet, with an action on the right: "12 variables   + Add". */
export function SubHeading({ title, action, accessory }: { title: string; action?: { label: string; icon: GlyphName; onPress: () => void }; accessory?: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
      <Text variant="subhead" accessibilityRole="header" style={{ flex: 1 }}>
        {title}
      </Text>
      {accessory}
      {action ? <GhostButton small icon={action.icon} label={action.label} onPress={action.onPress} /> : null}
    </View>
  );
}

/** Facts whose value is a command or a path, set as code. The others are words. */
const CODE_FACTS = new Set(['Command', 'Folder', 'File', 'Started in']);

/** Label and value pairs in a quiet box: "Command   npm run dev". */
export function FactTable({ facts }: { facts: { label: string; value: string }[] }) {
  const cw = useColorway();
  return (
    <Well style={{ paddingVertical: 4, paddingHorizontal: 16 }}>
      {facts.map((fact, i) => (
        <View
          key={fact.label}
          accessible
          accessibilityLabel={`${fact.label}: ${fact.value}`}
          style={{ flexDirection: 'row', gap: 14, paddingVertical: 10, borderTopWidth: i === 0 ? 0 : LINE, borderTopColor: cw.line }}
        >
          <Text variant="caption" tone="dim" style={{ width: 96, paddingTop: 1 }}>
            {fact.label}
          </Text>
          <Text variant="label" weight="medium" family={CODE_FACTS.has(fact.label) ? 'mono' : 'sans'} style={{ flex: 1, minWidth: 0 }}>
            {fact.value}
          </Text>
        </View>
      ))}
    </Well>
  );
}

/** A push's diff: one line per name, marked + ~ −, with the new value when shown. */
export function ChangeList({ changes, source, values }: { changes: EnvChangeView[]; source: string | null; values?: Record<string, string | null> }) {
  const cw = useColorway();
  const markColor = { add: cw.ok, change: cw.warn, remove: cw.danger };
  return (
    <Well style={{ paddingVertical: 4, paddingHorizontal: 16 }}>
      {changes.map((change, i) => {
        const line = changeLine(change, source);
        const value = values?.[change.name];
        return (
          <View
            key={change.name}
            accessible
            accessibilityLabel={`${change.name}: ${line.words}${change.loadsCode ? `. ${LOADS_CODE_LINE}` : ''}`}
            style={{ flexDirection: 'row', gap: 12, paddingVertical: 10, borderTopWidth: i === 0 ? 0 : LINE, borderTopColor: cw.line }}
          >
            <Text weight="medium" color={markColor[change.change]} style={{ width: 14, textAlign: 'center' }}>
              {line.mark}
            </Text>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                {change.loadsCode ? <Glyph name="triangle-exclamation-point" size={16} color={cw.warn} /> : null}
                <Text variant="label" weight="medium" style={{ flexShrink: 1, fontFamily: fonts.mono.medium }}>
                  {line.name}
                </Text>
              </View>
              <Text variant="caption" tone="dim">
                {line.words}
              </Text>
              {change.loadsCode ? (
                <Text variant="caption" color={cw.warn}>
                  {LOADS_CODE_LINE}
                </Text>
              ) : null}
              {value ? (
                <Text variant="caption" selectable numberOfLines={4} style={{ fontFamily: fonts.mono.medium }}>
                  {value}
                </Text>
              ) : null}
            </View>
          </View>
        );
      })}
    </Well>
  );
}

/** A member device: who, which device, since when, its role; Remove for the owner. */
export function MemberRow({ member, onRemove }: { member: EnvMemberView; onRemove?: () => void }) {
  return (
    <EnvRow
      icon={member.form === 'tablet' ? 'tablet' : 'smartphone'}
      title={member.label}
      lines={[{ text: memberDetail(member) }]}
      accessibilityLabel={`${member.label}, ${memberDetail(member)}, ${member.role}`}
      trailing={
        onRemove ? (
          <GhostButton small danger label="Remove" onPress={onRemove} />
        ) : (
          <Tag label={member.role} />
        )
      }
    />
  );
}

/** Six key words in two lines of three, large enough to read out over a call. */
export function SixWords({ words, label }: { words: string[]; label: string }) {
  const lines = [words.slice(0, 3).join(' '), words.slice(3).join(' ')];
  return (
    <Well style={{ padding: 16, gap: 6 }}>
      <View accessible accessibilityLabel={`${label}: ${words.join(' ')}`} style={{ gap: 6 }}>
        <Text variant="caption" tone="dim">
          {label}
        </Text>
        {lines.map((line) => (
          <Text key={line} variant="lead" weight="medium" selectable>
            {line}
          </Text>
        ))}
      </View>
    </Well>
  );
}

/** The eye at the end of a variable row. */
export function RevealButton({ shown, name, onPress, disabled }: { shown: boolean; name: string; onPress: () => void; disabled?: boolean }) {
  return <IconButton icon={shown ? 'eye-off' : 'eye'} label={shown ? `Hide ${name}` : `Show ${name}`} onPress={onPress} disabled={disabled} />;
}

/** Buttons side by side at equal widths, whatever their labels. `reversed` draws them right to left, keeping DOM (tab) order. */
export function ButtonRow({ children, reversed = false }: { children: ReactNode; reversed?: boolean }) {
  return (
    <View style={{ flexDirection: reversed ? 'row-reverse' : 'row', gap: 12 }}>
      {Children.toArray(children).map((child, i) => (
        <View key={i} style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0 }}>
          {child}
        </View>
      ))}
    </View>
  );
}

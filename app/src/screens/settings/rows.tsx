/** Grouped rows for settings: a plate of rows with thin lines between them. */
import { Children, Fragment, isValidElement, type ReactNode } from 'react';
import { View } from 'react-native';

import { Switch } from '../../ui/controls';
import { Plate, Rule } from '../../ui/paper';
import { Text } from '../../ui/Text';
import { useColorway, useScreen } from '../../ui/theme';

/** Rows keep this distance from the plate's line. */
export const ROW_PAD = 14;

export function Section({ title, footer, children }: { title: string; footer?: string; children: ReactNode }) {
  return (
    <View style={{ gap: 9 }}>
      <Text variant="label" weight="medium" tone="dim" accessibilityRole="header">
        {title}
      </Text>
      {children}
      {footer ? (
        <Text variant="caption" tone="faint">
          {footer}
        </Text>
      ) : null}
    </View>
  );
}

/** Rows on one plate. */
export function Group({ children }: { children: ReactNode }) {
  const cw = useColorway();
  const rows = Children.toArray(children).filter(Boolean);
  return (
    <View>
      <Plate fill={cw.card} line={cw.lineQuiet} />
      {rows.map((row, i) => (
        // By its own key: when a row goes, the ones below it stay the same and aren't built again.
        <Fragment key={isValidElement(row) ? row.key : i}>
          {i > 0 ? <Rule inset={ROW_PAD} /> : null}
          {row}
        </Fragment>
      ))}
    </View>
  );
}

export function Row({ label, detail, children }: { label: string; detail?: string; children?: ReactNode }) {
  const { compact } = useScreen();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: compact ? 52 : 56, paddingHorizontal: ROW_PAD, paddingVertical: 6 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="subhead">{label}</Text>
        {detail ? (
          <Text variant="caption" tone="dim">
            {detail}
          </Text>
        ) : null}
      </View>
      {children}
    </View>
  );
}

/** Label on the left, a value on the right (read-only facts). */
export function ValueRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <Row label={label}>
      <Text variant={mono ? 'mono' : 'body'} tone="dim" numberOfLines={1} selectable style={{ flexShrink: 1, textAlign: 'right' }}>
        {value}
      </Text>
    </Row>
  );
}

export function SwitchRow({ label, detail, value, onChange }: { label: string; detail?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <Row label={label} detail={detail}>
      <Switch label={label} value={value} onChange={onChange} />
    </Row>
  );
}

/** Small building blocks shared by the key editor and page settings. */
import { createContext, type ReactNode, useContext, useMemo } from 'react';
import { type StyleProp, View, type ViewStyle } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import type { Platform } from '../../protocol';
import { arriving } from '../../theme/motion';
import { useLive } from '../../state/live';
import { useStore } from '../../state/store';
import { Glyph, type GlyphName } from '../../ui/Icon';
import { carry } from '../../ui/layers';
import { FieldFace } from '../../ui/controls';
import { Plate, Rule } from '../../ui/paper';
import { Text } from '../../ui/Text';
import { useColorway } from '../../ui/theme';
import { appNameFromId } from './actionModel';

const WELL_PAD = 14;

/** Facts about the computer and page every action editor needs. */
export interface EditorEnv {
  agentId: string;
  platform: Platform;
  computerName: string;
  /** Page's project folder, if set. */
  pageCwd?: string;
}

const EnvContext = carry(createContext<EditorEnv | null>(null));
export const EnvProvider = EnvContext.Provider;

export function useEnv(): EditorEnv {
  const env = useContext(EnvContext);
  if (!env) throw new Error('useEnv outside EnvProvider');
  return env;
}

/** Builds the editor environment for a computer and page from the store. */
export function useEditorEnv(agentId: string, pageCwd: string | undefined): EditorEnv | null {
  const platform = useStore((s) => s.computers.find((c) => c.agentId === agentId)?.platform);
  const computerName = useStore((s) => s.computers.find((c) => c.agentId === agentId)?.name);
  return useMemo(
    () => (platform && computerName !== undefined ? { agentId, platform, computerName, pageCwd } : null),
    [agentId, platform, computerName, pageCwd],
  );
}

/** True when the live session is with this computer and connected. */
export function useOnline(agentId: string): boolean {
  return useLive((s) => s.status === 'online' && s.agent?.agentId === agentId);
}

/** App name from the computer's list, or a readable guess from its id when the list is missing. */
export function useAppName(appId: string | undefined, fallback?: string): string {
  const name = useLive((s) => (appId ? s.apps?.find((a) => a.id === appId)?.name : undefined));
  if (!appId) return '';
  return name ?? (fallback || appNameFromId(appId));
}

export function Section({ label, children, gap = 12 }: { label?: string; children: ReactNode; gap?: number }) {
  return (
    <View style={{ gap }}>
      {label ? (
        <Text variant="label" tone="dim">
          {label}
        </Text>
      ) : null}
      {children}
    </View>
  );
}

/** A quiet area that groups related controls; `raised` makes a sheet that lies on it instead. */
export function Well({
  children,
  gap = 16,
  raised,
  accessibilityLabel,
}: {
  children: ReactNode;
  gap?: number;
  /** For a group inside another Well: a sheet of its own, so it stands apart. */
  raised?: boolean;
  accessibilityLabel?: string;
}) {
  const cw = useColorway();
  return (
    <View accessibilityLabel={accessibilityLabel} style={{ padding: WELL_PAD, gap }}>
      <Plate fill={raised ? cw.card : cw.soft} line={raised ? cw.lineQuiet : cw.line} />
      {children}
    </View>
  );
}

/** A thin line between sections. */
export function Divider() {
  return <Rule />;
}

/** The frame of a text input with extras beside it (a search sign, a button to clear it), in a row. */
export function InputFrame({ children, focused, style }: { children: ReactNode; focused?: boolean; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', minHeight: 48 }, style]}>
      <FieldFace focused={focused} />
      {children}
    </View>
  );
}

type NoticeTone = 'info' | 'warn' | 'ok' | 'fail';

const NOTICE_GLYPH: Record<NoticeTone, GlyphName> = { info: 'info', warn: 'triangle-exclamation-point', ok: 'check', fail: 'circle-x' };

/** One inline message: what is going on and what to do about it. The whole of it is tinted. */
export function Notice({
  tone = 'info',
  title,
  detail,
  children,
}: {
  tone?: NoticeTone;
  title: string;
  detail?: string;
  children?: ReactNode;
}) {
  const cw = useColorway();
  const color = { info: cw.textDim, warn: cw.warn, ok: cw.ok, fail: cw.danger }[tone];
  const fill = { info: cw.sel, warn: cw.warnTint, ok: cw.okTint, fail: cw.dangerTint }[tone];
  return (
    <Animated.View
      entering={arriving(FadeIn.duration(180))}
      accessibilityLiveRegion="polite"
      accessible
      accessibilityLabel={[title, detail].filter(Boolean).join('. ')}
      style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start', paddingVertical: 11, paddingHorizontal: 12 }}
    >
      <Plate fill={fill} />
      <Glyph name={NOTICE_GLYPH[tone]} size={18} color={color} />
      <View style={{ flex: 1, gap: 3 }}>
        <Text variant="label" weight="medium">
          {title}
        </Text>
        {detail ? (
          <Text variant="label">
            {detail}
          </Text>
        ) : null}
        {children}
      </View>
    </Animated.View>
  );
}

/** A label and description on the left, a control on the right. */
export function SettingRow({ title, detail, children }: { title: string; detail?: ReactNode; children: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="subhead">{title}</Text>
        {typeof detail === 'string' ? (
          <Text variant="label" tone="dim">
            {detail}
          </Text>
        ) : (
          detail
        )}
      </View>
      {children}
    </View>
  );
}

/**
 * Signs and icons. Signs are lucide outlines (see signs.ts), drawn as one thin line; an app's own
 * icon comes from the computer and is shown as it is.
 */
import { Component, memo, type ReactNode, useEffect, useMemo } from 'react';
import { Image, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { connection } from '../net/connection';
import { drawableIcon } from '../net/iconData';
import { iconCanary, useIconCanary } from '../state/iconCanary';
import { useLive } from '../state/live';
import { useStore } from '../state/store';
import type { KeyIcon } from '../state/model';
import { Plate } from './paper';
import { resolveGlyph } from './resolveGlyph';
import { type GlyphName, SIGNS } from './signs';
import { useColorway } from './theme';

export { resolveGlyph, type GlyphName };

/** Line thickness in dp: 1.65 on a 24 dp sign, and only a little more on the large ones of a key. */
const lineWidth = (size: number) => (size <= 24 ? (1.65 * size) / 24 : 1.65 + (size - 24) * 0.015);

export const Glyph = memo(function Glyph({ name, size = 20, color }: { name: GlyphName; size?: number; color: string }) {
  return (
    // Positioned so it paints above plates drawn before it (browsers paint absolutely positioned
    // layers over unpositioned content).
    <Svg width={size} height={size} viewBox="0 0 24 24" pointerEvents="none" style={{ position: 'relative' }}>
      <Path
        d={SIGNS[name]}
        fill="none"
        stroke={color}
        strokeWidth={(Math.max(1.1, lineWidth(size)) * 24) / size}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
});

interface AppIconProps {
  appId: string;
  size: number;
}

function IconPlaceholder({ size }: Omit<AppIconProps, 'appId'>) {
  const cw = useColorway();
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Plate fill={cw.soft} line={cw.lineQuiet} />
      <Glyph name="app-window" size={Math.round(size * 0.5)} color={cw.textFaint} />
    </View>
  );
}

/**
 * Whether a computer's icon may draw now, under the crash canary (state/iconCanary.ts): not before
 * the previous launch's mark is read, never for a computer whose icons were drawing when AuthDeck
 * last closed, and the first time in a launch only once the mark naming the computer is saved.
 */
function useCanaryPermit(icon: object | null): { mayDraw: boolean; onDrawn: () => void } {
  const agentId = useStore((s) => s.activeId);
  const checked = useIconCanary((s) => s.checked);
  const hidden = useIconCanary((s) => agentId !== null && s.hidden.includes(agentId));
  const armed = useIconCanary((s) => agentId !== null && s.armed.includes(agentId));
  const allowed = icon !== null && agentId !== null && checked && !hidden;
  const drewBefore = icon !== null && iconCanary.hasDrawn(icon);
  const needsMark = allowed && !drewBefore;
  useEffect(() => {
    if (!needsMark || !icon || !agentId) return;
    iconCanary.begin(agentId, icon);
    return () => iconCanary.abandon(icon);
  }, [needsMark, agentId, icon]);
  return {
    mayDraw: allowed && (drewBefore || armed),
    onDrawn: () => {
      if (icon) iconCanary.finish(icon);
    },
  };
}

/** Draws the computer's icon; anything that isn't a well-formed PNG icon draws the placeholder. */
function ComputerIcon({ appId, size }: AppIconProps) {
  const icon = useLive((s) => s.icons[appId]);
  const online = useLive((s) => s.status === 'online');
  // Kept in memory while shown; past the memory budget, icons not shown may be dropped.
  useEffect(() => connection.holdIcon(appId), [appId]);
  useEffect(() => {
    if (icon === undefined && online) void connection.loadIcons([appId]);
  }, [appId, icon, online]);
  const drawable = useMemo(() => drawableIcon(icon), [icon]);
  const { mayDraw, onDrawn } = useCanaryPermit(drawable ? (icon as object) : null);

  if (!drawable || !mayDraw) return <IconPlaceholder size={size} />;
  return (
    <Image
      source={{ uri: `data:image/png;base64,${drawable.base64}` }}
      style={{ width: size, height: size }}
      resizeMode="contain"
      accessibilityIgnoresInvertColors
      onLoad={onDrawn}
      onError={onDrawn}
    />
  );
}

/**
 * Catches an icon that fails while drawing in JS, so one bad icon shows the
 * placeholder instead of taking down the screen. Tries again when the icon changes.
 */
class IconBoundary extends Component<AppIconProps & { icon: unknown; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidUpdate(previous: { icon: unknown }): void {
    if (this.state.failed && previous.icon !== this.props.icon) this.setState({ failed: false });
  }

  render() {
    if (this.state.failed) return <IconPlaceholder size={this.props.size} />;
    return this.props.children;
  }
}

/** An app's own icon, fetched from the computer. Shows a quiet plate until it arrives. */
export const AppIcon = memo(function AppIcon(props: AppIconProps) {
  const icon = useLive((s) => s.icons[props.appId]);
  return (
    <IconBoundary {...props} icon={icon}>
      <ComputerIcon {...props} />
    </IconBoundary>
  );
});

/** What a key shows: a sign, an app's icon, or nothing. */
export function KeyIconView({ icon, size, color }: { icon: KeyIcon; size: number; color: string }) {
  if (icon.kind === 'glyph') return <Glyph name={resolveGlyph(icon.name)} size={size} color={color} />;
  if (icon.kind === 'app') return <AppIcon appId={icon.appId} size={appIconSize(size)} />;
  return null;
}

/** App icons carry their own margin, so they are drawn a little larger than a sign. */
export function appIconSize(size: number): number {
  return Math.round(size * 1.17);
}

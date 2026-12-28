/**
 * Signs and icons. Signs are lucide outlines (see signs.ts), drawn as one thin line; an app's own
 * icon comes from the computer and is shown as it is.
 */
import { Component, memo, type ReactNode, useEffect, useMemo, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';

import { connection } from '../net/connection';
import { drawableIcon } from '../net/iconData';
import { iconCanary, useIconCanary } from '../state/iconCanary';
import { useLive } from '../state/live';
import { useStore } from '../state/store';
import type { KeyIcon } from '../state/model';
import { Glyph } from './glyph';
import { Sometimes } from './moves';
import { Plate } from './paper';
import { resolveGlyph } from './resolveGlyph';
import type { GlyphName } from './signs';
import { useColorway } from './theme';

export { Glyph, resolveGlyph, type GlyphName };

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

/** How long a picture takes to come over its plate the first time. */
const PICTURE_MS = 200;

/**
 * Draws the computer's icon; anything that isn't a well-formed PNG icon draws the placeholder. The plate stays
 * until the picture is there and then goes, so nothing is ever empty in between.
 */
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
  // One that was drawn before in this launch is there at once.
  const [known] = useState(() => !!icon && iconCanary.hasDrawn(icon));
  const [seen, setSeen] = useState(known ? icon : null);

  if (icon === null) return <IconPlaceholder size={size} />;
  const shows = drawable !== null && mayDraw;
  return (
    <View style={{ width: size, height: size }}>
      <Sometimes on={!shows || seen !== icon} style={styles.abs}>
        <IconPlaceholder size={size} />
      </Sometimes>
      {shows ? (
        <Image
          source={{ uri: `data:image/png;base64,${drawable.base64}` }}
          style={[styles.abs, { width: size, height: size }]}
          resizeMode="contain"
          fadeDuration={known ? 0 : PICTURE_MS}
          accessibilityIgnoresInvertColors
          onLoad={() => {
            onDrawn();
            setSeen(icon);
          }}
          onError={onDrawn}
        />
      ) : null}
    </View>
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

const styles = StyleSheet.create({ abs: { position: 'absolute', left: 0, top: 0 } });

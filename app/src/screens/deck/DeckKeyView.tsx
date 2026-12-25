/**
 * One key on the deck, positioned on a spring so it can shuffle aside while another
 * key is dragged. In edit mode it shows a sign to remove it and can be dragged after a short hold.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type HostInstance, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  type SharedValue,
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { sublegend, sublegendIsCode, summary } from '../../lib/describe';
import { haptics } from '../../lib/haptics';
import { IN_DECK } from '../../platform/deviceNoun';
import type { Platform } from '../../protocol';
import { useLive } from '../../state/live';
import type { DeckKey } from '../../state/model';
import { arriving, springs } from '../../theme/motion';
import { Press, TOUCH } from '../../ui/controls';
import { Glyph } from '../../ui/Icon';
import { Keycap } from '../../ui/Keycap';
import type { Point, Rect } from '../../ui/ContextMenu';
import { useColorway } from '../../ui/theme';
import { Plate } from '../../ui/paper';
import { type Geo, slotAt, slotOrigin } from './grid';
import { otpFaces } from './OtpFace';

const DRAG_HOLD_MS = 170;
/** Delay between neighbouring keys when the computer comes back and they take their colours again, for a diagonal wave. */
const WAVE_STEP_MS = 35;
/** Side of the plate that removes a key; what the finger can hit is larger. */
const BADGE = 22;

export interface KeyHandlers {
  onPress: (index: number) => void;
  /** `at`: where the mouse asked for it. */
  onMenu: (index: number, rect: Rect, at?: Point) => void;
  onRemove: (index: number) => void;
  onHover: (from: number, to: number) => void;
  onDrop: (from: number, to: number) => void;
}

interface Props extends KeyHandlers {
  data: DeckKey;
  index: number;
  /** Where the key sits right now (differs from index while another key is dragged). */
  slot: number;
  geo: Geo;
  geoSV: SharedValue<Geo>;
  editing: boolean;
  selected: boolean;
  dimmed: boolean;
  /** The key's page is on screen, so a 2FA key's code ticks. */
  ticking: boolean;
  platform: Platform;
  showSublegend: boolean;
}

export const DeckKeyView = memo(function DeckKeyView(props: Props) {
  const { data, index, slot, geo, geoSV, editing, selected, dimmed, ticking, platform, showSublegend } = props;
  const cw = useColorway();
  const runState = useLive((s) => s.keyStates[data.id] ?? null);
  const failTick = useLive((s) => s.failTicks[data.id] ?? 0);

  const origin = slotOrigin(geo, slot);
  const corner = Math.max(BADGE, Math.min(TOUCH, Math.floor(Math.min(geo.cellW, geo.cellH) / 2)));
  const x = useSharedValue(origin.x);
  const y = useSharedValue(origin.y);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const dragging = useSharedValue(0);
  const hover = useSharedValue(index);
  const [held, setHeld] = useState(false);
  const ref = useRef<HostInstance>(null);
  const handlers = useRef<KeyHandlers>(props);
  handlers.current = props;

  // Spring to a new slot (shuffle while dragging, a key moved). A new grid (rotation, a resized
  // window) jumps there at once: the keys are already drawn at the new size, and springing from the
  // old places would leave them outside the plate until they settle.
  const placedGeo = useRef(geo);
  useEffect(() => {
    if (dragging.value) return;
    if (placedGeo.current !== geo) {
      placedGeo.current = geo;
      x.value = origin.x;
      y.value = origin.y;
      return;
    }
    x.value = withSpring(origin.x, springs.settle);
    y.value = withSpring(origin.y, springs.settle);
  }, [origin.x, origin.y, x, y, dragging, geo]);

  const hoverJS = (from: number, to: number) => {
    haptics.tick();
    handlers.current.onHover(from, to);
  };
  const dropJS = (from: number, to: number) => handlers.current.onDrop(from, to);
  const liftJS = () => {
    haptics.lift();
    setHeld(true);
  };
  const settleJS = () => setHeld(false);

  const drag = usePanGesture({
    enabled: editing,
    activateAfterLongPress: DRAG_HOLD_MS,
    onActivate: () => {
      'worklet';
      dragging.value = 1;
      startX.value = x.value;
      startY.value = y.value;
      hover.value = index;
      scheduleOnRN(liftJS);
    },
    onUpdate: (e) => {
      'worklet';
      x.value = startX.value + e.translationX;
      y.value = startY.value + e.translationY;
      const to = slotAt(geoSV.value, x.value, y.value);
      if (to !== hover.value) {
        hover.value = to;
        scheduleOnRN(hoverJS, index, to);
      }
    },
    onDeactivate: () => {
      'worklet';
      const g = geoSV.value;
      const o = slotOrigin(g, hover.value);
      x.value = withSpring(o.x, springs.settle);
      y.value = withSpring(o.y, springs.settle);
      scheduleOnRN(dropJS, index, hover.value);
    },
    onFinalize: () => {
      'worklet';
      dragging.value = 0;
      scheduleOnRN(settleJS);
    },
  });

  const place = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value }],
    zIndex: dragging.value ? 100 : 1,
  }));

  const sub = showSublegend ? sublegend(data.action, platform) : '';
  const tone = cw.caps[data.color] ?? cw.caps.alpha;
  const label = data.label || (data.action || data.otp ? '' : 'New key');
  // Memoised so the keycap keeps skipping re-renders while other keys shuffle during a drag.
  const otp = useMemo(() => (data.otp ? otpFaces(data, tone, geo.cellW, geo.cellH, ticking) : null), [data, tone, geo.cellW, geo.cellH, ticking]);

  // Stable, so the memoised Keycap skips re-rendering while other keys shuffle during a drag.
  const press = useCallback(() => handlers.current.onPress(index), [index]);
  const openMenu = useCallback(
    (at?: Point) => {
      ref.current?.measureInWindow((mx: number, my: number, width: number, height: number) => {
        handlers.current.onMenu(index, { x: mx, y: my, width, height }, at);
      });
    },
    [index],
  );

  const holdMenu = useCallback(() => openMenu(), [openMenu]);

  const slotCol = slot % geo.cols;
  const slotRow = Math.floor(slot / geo.cols);
  return (
    <GestureDetector gesture={drag}>
      <Animated.View ref={ref} style={[{ position: 'absolute', left: 0, top: 0, width: geo.cellW, height: geo.cellH }, place]}>
        <Animated.View entering={arriving(FadeIn.duration(150))} exiting={FadeOut.duration(120)} style={{ flex: 1 }}>
          <Keycap
            width={geo.cellW}
            height={geo.cellH}
            tone={tone}
            label={label}
            sublegend={sub || undefined}
            sublegendCode={sublegendIsCode(data.action)}
            icon={data.icon}
            face={otp?.face}
            foot={otp?.foot}
            state={runState}
            failTick={failTick}
            // A 2FA key stays lit offline: its code can still be read and typed by hand.
            dimmed={dimmed && !editing && !data.otp}
            wave={(slotCol + slotRow) * WAVE_STEP_MS}
            lifted={held}
            selected={selected}
            silent={editing}
            onPress={press}
            onLongPress={editing ? undefined : holdMenu}
            onMenu={openMenu}
            accessibilityLabel={
              data.otp
                ? `${data.label || '2FA code'}, 2FA code. Types the code on the computer`
                : [data.label || 'Unnamed key', summary(data.action, platform)].join(', ')
            }
            accessibilityHint={editing ? 'Opens the key editor. Hold and drag to move it.' : IN_DECK ? 'The right mouse button shows more options' : 'Hold for more options'}
          />
          {editing ? (
            <Press
              onPress={() => handlers.current.onRemove(index)}
              accessibilityLabel={`Remove ${data.label || 'key'}`}
              hitSlop={6}
              // The sign is small; what one presses is the corner of the key around it.
              style={{ position: 'absolute', left: -5, top: -9, width: corner, height: corner }}
            >
              <View style={{ width: BADGE, height: BADGE, alignItems: 'center', justifyContent: 'center' }}>
                <Plate fill={cw.card} line={cw.pen} />
                <Glyph name="minus" size={14} color={cw.text} />
              </View>
            </Press>
          ) : null}
        </Animated.View>
      </Animated.View>
    </GestureDetector>
  );
});

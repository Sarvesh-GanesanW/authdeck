/**
 * Horizontal pages that follow the finger, rubber-band at the ends and settle on a
 * spring that carries the release velocity, like the iOS home screen.
 * The pages within KEEP_AROUND of the one at rest stay mounted, so a switch to a nearby page only
 * slides views that already exist. Pages joining that range are built after the pages come to
 * rest, one after the other in quiet moments, as a low-priority transition that a swipe or a tap interrupts.
 */
import { type ReactNode, startTransition, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  type SharedValue,
  cancelAnimation,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { AT_REST, follow, speedOf, type Trail } from '../../lib/finger';
import { whenIdle } from '../../lib/idle';
import { loose, rubberBand } from '../../theme/motion';
import { useInert } from '../../ui/keyboard';
import { OnScreen, PageNear, PageShown } from './pageSeen';

const PAGE_GAP = 48;
/**
 * Pages kept mounted on each side of the page at rest: a whole deck of up to seven pages, so a tap
 * on any tab only slides pages that already exist (building one takes a few hundred ms on a slow phone).
 */
const KEEP_AROUND = 3;

interface Props {
  count: number;
  index: number;
  /** Continuous position in pages; shared with the page tabs. */
  pos: SharedValue<number>;
  /** The page it is on or on its way to (set by the pager and by goTo). */
  target: SharedValue<number>;
  width: number;
  height: number;
  /** A swipe turned to another page. The pager is on its way there already. */
  onIndex: (i: number) => void;
  pageKey: (i: number) => string;
  /** Draws page `i`; `current` is false for the neighbours waiting off-screen. */
  renderPage: (i: number, current: boolean) => ReactNode;
}

export function Pager({ count, index, pos, target, width, height, onIndex, pageKey, renderPage }: Props) {
  const start = useSharedValue(0);
  const trail = useSharedValue<Trail>(AT_REST);
  const stride = width + PAGE_GAP;

  const pan = usePanGesture({
    enabled: count > 1,
    activeOffsetX: [-14, 14],
    failOffsetY: [-18, 18],
    onBegin: () => {
      'worklet';
      cancelAnimation(pos);
      start.value = pos.value;
      trail.value = AT_REST;
    },
    onUpdate: (e) => {
      'worklet';
      trail.value = follow(trail.value, e.translationX);
      const raw = start.value - e.translationX / stride;
      const last = count - 1;
      if (raw < 0) pos.value = -rubberBand(-raw * stride, stride) / stride;
      else if (raw > last) pos.value = last + rubberBand((raw - last) * stride, stride) / stride;
      else pos.value = raw;
    },
    onDeactivate: (e) => {
      'worklet';
      if (e.canceled) return;
      const v = -speedOf(e.velocityX, follow(trail.value, e.translationX)) / stride;
      // From the page it was on its way to, so that two quick swipes go two pages far.
      const from = target.value;
      // From where the finger is by now: the last bit of its way may not have been drawn yet.
      let to = Math.round(start.value - e.translationX / stride + v * 0.18);
      to = Math.max(from - 1, Math.min(from + 1, to));
      to = Math.max(0, Math.min(count - 1, to));
      target.value = to;
      pos.value = loose(to, v);
      if (to !== from) scheduleOnRN(onIndex, to);
    },
    onFinalize: (e) => {
      'worklet';
      // A finger that only touched it on its way, or a swipe that something else took over (a key that is
      // dragged), changes nothing about where it goes.
      if (e.canceled && pos.value !== target.value) pos.value = loose(target.value, 0);
    },
  });

  // The page the pager last came to rest on; the pages around it are the ones kept mounted.
  const [rested, setRested] = useState(index);
  const comeToRest = (page: number) => startTransition(() => setRested(page));
  // How far around `rested` pages are mounted. It starts at 0, so the first screen builds only the
  // page shown, and grows a page per side at a time after that.
  const [reach, setReach] = useState(0);
  useEffect(() => {
    if (reach >= KEEP_AROUND) return;
    return whenIdle(() => startTransition(() => setReach((r) => Math.min(KEEP_AROUND, r + 1))));
  }, [reach]);
  useAnimatedReaction(
    () => (pos.value === target.value ? target.value : null),
    (now, before) => {
      if (now !== null && now !== before) scheduleOnRN(comeToRest, now);
    },
  );

  const mounted: number[] = [];
  for (let i = 0; i < count; i++) {
    if (i === index || Math.abs(i - rested) <= reach) mounted.push(i);
  }

  return (
    <GestureDetector gesture={pan}>
      <View style={{ width, height }}>
        {mounted.map((i) => (
          <PageSlot key={pageKey(i)} i={i} away={Math.abs(i - index)} pos={pos} stride={stride} width={width} height={height}>
            {renderPage(i, i === index)}
          </PageSlot>
        ))}
      </View>
    </GestureDetector>
  );
}

function PageSlot({
  i,
  away,
  pos,
  stride,
  width,
  height,
  children,
}: {
  i: number;
  /** Pages between this one and the one on screen. */
  away: number;
  pos: SharedValue<number>;
  stride: number;
  width: number;
  height: number;
  children: ReactNode;
}) {
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: (i - pos.value) * stride }] }));
  const current = away === 0;
  const onScreen = useRef(current);
  onScreen.current = current;
  // In a window the Tab key would otherwise walk through the pages off to the side.
  const aside = useInert(!current);
  return (
    <Animated.View
      ref={aside}
      style={[{ position: 'absolute', left: 0, top: 0, width, height }, style]}
      importantForAccessibility={current ? 'auto' : 'no-hide-descendants'}
      accessibilityElementsHidden={!current}
    >
      <OnScreen.Provider value={onScreen}>
        <PageNear.Provider value={away <= 1}>
          <PageShown.Provider value={current}>{children}</PageShown.Provider>
        </PageNear.Provider>
      </OnScreen.Provider>
    </Animated.View>
  );
}

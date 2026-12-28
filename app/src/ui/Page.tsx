/**
 * Pages over pages. A page comes in from the right over the one below, which steps back a little, and it
 * goes out there again. On an iPhone or iPad a finger from the left edge pulls it out and can still change its
 * mind. Android has its own gesture there and sends the back button: with both, one swipe would go back twice.
 * What lies covered is not drawn.
 *
 * In a browser and in the computer deck pages change at once.
 */
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Keyboard, Platform, StyleSheet, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, type SharedValue, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';

import { loose, timings, whenDrawn } from '../theme/motion';
import { ON_WEB, useInert } from './keyboard';
import { LINE } from './paper';
import { Standing, StandsContext } from './stands';
import { useColorway, useScreen } from './theme';
import { useBack } from './useBack';

/** How far the page below steps back, as a share of the width. */
const STEP_BACK = 0.24;
/** The strip at the left edge where a finger takes hold of the page. */
const EDGE = 28;
/** Let go of beyond this share of the width it goes; thrown faster than THROW (dp a second) it goes from anywhere. */
const LET_GO = 0.35;
const THROW = 500;
const PULLS = Platform.OS === 'ios';

interface Stage {
  /** How far the page on top is in: 0 out of sight, 1 in its place. */
  cover: SharedValue<number>;
  /** It lies in its place, over everything. */
  setCovered: (covered: boolean) => void;
}

const StageContext = createContext<Stage | null>(null);
const CoveredContext = createContext(false);

/** Whether another page covers the one this is on. What moves by itself can rest then. */
export function usePageCovered(): boolean {
  return useContext(CoveredContext);
}

/**
 * The page `below`, and one that comes over it (Page) in `children`. `startsCovered`: that one is there
 * from the beginning, and doesn't come in.
 */
export function Pages({ below, startsCovered = false, children }: { below: ReactNode; startsCovered?: boolean; children: ReactNode }) {
  const { width } = useScreen();
  const around = useContext(CoveredContext);
  const cover = useSharedValue(startsCovered ? 1 : 0);
  const [covered, setCovered] = useState(startsCovered);
  const [stage] = useState<Stage>(() => ({ cover, setCovered }));
  const style = useAnimatedStyle(() => ({ opacity: cover.value >= 1 ? 0 : 1, transform: [{ translateX: -cover.value * width * STEP_BACK }] }));
  const inert = useInert(covered);
  return (
    <StageContext.Provider value={stage}>
      <Animated.View
        ref={inert}
        style={[styles.fill, ON_WEB ? null : style]}
        importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={covered}
      >
        <CoveredContext.Provider value={around || covered}>{below}</CoveredContext.Provider>
      </Animated.View>
      {children}
    </StageContext.Provider>
  );
}

/** A page over the one below while `open`. `onClose` leaves it: the back button asks for it, and a finger that pulls the page out. Without it the page stays. */
export function Page({ open, onClose, children }: { open: boolean; onClose?: () => void; children: ReactNode }) {
  const [there, setThere] = useState(open);
  // It was there before anybody pressed anything.
  const [fromStart] = useState(open);
  if (open && !there) setThere(true);
  const wanted = useRef(open);
  wanted.current = open;
  const gone = useCallback(() => {
    if (!wanted.current) setThere(false);
  }, []);
  useBack(open && !!onClose, () => {
    onClose?.();
    return true;
  });
  if (ON_WEB) return open ? <AtOnce>{children}</AtOnce> : null;
  if (!there) return null;
  return (
    <Sliding open={open} atOnce={fromStart} onClose={onClose} onGone={gone}>
      {children}
    </Sliding>
  );
}

function AtOnce({ children }: { children: ReactNode }) {
  const cw = useColorway();
  const { setCovered } = useContext(StageContext)!;
  useEffect(() => {
    setCovered(true);
    return () => setCovered(false);
  }, [setCovered]);
  return <View style={[StyleSheet.absoluteFill, { backgroundColor: cw.page }]}>{children}</View>;
}

function Sliding({ open, atOnce, onClose, onGone, children }: { open: boolean; atOnce: boolean; onClose?: () => void; onGone: () => void; children: ReactNode }) {
  const cw = useColorway();
  const { width } = useScreen();
  const { cover, setCovered } = useContext(StageContext)!;
  const [standing] = useState(() => new Standing());
  /** It has set out, or stands. */
  const came = useRef(false);
  /** A finger threw it out: it is on its way already when `open` turns false, or out of sight. */
  const thrown = useRef(false);
  const away = useRef(false);
  const wentAway = useCallback(() => {
    away.current = true;
    onGone();
  }, [onGone]);
  /** It is to be open. It may be closed again before it has set out. */
  const meant = useSharedValue(open);

  useEffect(() => {
    meant.value = open;
    const stands = () => {
      standing.stand();
      setCovered(true);
    };
    const comeIn = () => {
      'worklet';
      cover.value = withTiming(1, timings.open, (done) => {
        if (done) scheduleOnRN(stands);
      });
    };
    if (open) {
      thrown.current = false;
      away.current = false;
      if (came.current) {
        // On its way out: it turns around where it is.
        scheduleOnUI(comeIn);
      } else if (atOnce) {
        cover.value = 1;
        stands();
      } else {
        Keyboard.dismiss();
        // It is drawn first, out of sight.
        scheduleOnUI(() => {
          'worklet';
          whenDrawn(meant, comeIn);
        });
      }
      came.current = true;
      return;
    }
    setCovered(false);
    if (thrown.current) {
      if (away.current) onGone();
      return;
    }
    Keyboard.dismiss();
    cover.value = withTiming(0, timings.back, (done) => {
      if (done) scheduleOnRN(onGone);
    });
  }, [open, atOnce, cover, meant, standing, setCovered, onGone]);

  // Taken away at once, when the app starts over: the page below is there again.
  useEffect(
    () => () => {
      meant.value = false;
      cover.value = 0;
      setCovered(false);
    },
    [cover, meant, setCovered],
  );

  const hold = useCallback(() => setCovered(false), [setCovered]);
  const letGo = useCallback(
    (goes: boolean) => {
      if (!goes) return setCovered(true);
      thrown.current = true;
      onClose?.();
    },
    [setCovered, onClose],
  );
  const pull = usePanGesture({
    enabled: PULLS && open && !!onClose,
    hitSlop: { left: 0, width: EDGE },
    activeOffsetX: 8,
    failOffsetY: [-16, 16],
    onActivate: () => {
      'worklet';
      cancelAnimation(cover);
      scheduleOnRN(hold);
    },
    onUpdate: (e) => {
      'worklet';
      cover.value = Math.min(1, Math.max(0, 1 - e.translationX / width));
    },
    onDeactivate: (e) => {
      'worklet';
      const goes = !e.canceled && (e.velocityX > THROW || (cover.value < 1 - LET_GO && e.velocityX > -200));
      scheduleOnRN(letGo, goes);
      cover.value = loose(goes ? 0 : 1, -e.velocityX / width, (done) => {
        'worklet';
        if (done && goes) scheduleOnRN(wentAway);
      });
    },
  });

  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: (1 - cover.value) * width }] }));
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={open ? 'auto' : 'box-none'}>
      <GestureDetector gesture={pull}>
        <Animated.View style={[styles.fill, { backgroundColor: cw.page }, slide]} accessibilityViewIsModal>
          <View pointerEvents="none" style={[styles.edge, { backgroundColor: cw.lineStrong }]} />
          <StandsContext.Provider value={standing}>{children}</StandsContext.Provider>
          {/* On its way out it takes no more orders. */}
          {open ? null : <View style={StyleSheet.absoluteFill} />}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // Beside the page: seen only while it moves.
  edge: { position: 'absolute', left: -LINE, top: 0, bottom: 0, width: LINE },
});

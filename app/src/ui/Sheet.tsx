/**
 * Adaptive sheet. Phones: a sheet of paper rising from the bottom, with a line of ink on top, that
 * swipes down to dismiss. Tablets and computers: a centred panel inside a double frame. In the window of
 * the computer deck it is always that panel, however narrow the window, and it stays where it is.
 *
 * On a phone one finger moves what is in the sheet and the sheet itself: the content first, and once
 * that is at its top the sheet comes along. It can be caught at any moment, and let go of it goes on
 * with the speed of the finger.
 */
import { createContext, type ReactNode, type RefObject, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  type FlatListProps,
  type GestureResponderEvent,
  Keyboard,
  type LayoutChangeEvent,
  Modal,
  Platform,
  ScrollView,
  type ScrollViewInstance,
  type ScrollViewProps,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { create } from 'zustand';
import { GestureDetector, GestureHandlerRootView, GestureStateManager, useNativeGesture, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  scrollTo,
  type SharedValue,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';

import { AT_REST, follow, speedOf, type Trail } from '../lib/finger';
import { IN_DECK } from '../platform/deviceNoun';
import { loose, springs, timings, whenDrawn } from '../theme/motion';
import { Backdrop } from './Backdrop';
import { IconButton, TOUCH } from './controls';
import { ON_WEB, useKeyboardLayer, webProps } from './keyboard';
import { AROUND_FIELD, KeyboardScrollMemory, scrollToFollow, scrollToShow, sheetRoom, type Span } from './keyboardScroll';
import { carry, InLayer } from './layers';
import { PanelFace } from './Panel';
import { Standing, StandsContext } from './stands';
import { Text } from './Text';
import { useColorway, useScreen } from './theme';

interface SheetProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  /** Words shown under the title. */
  subtitle?: ReactNode;
  children: ReactNode;
  /** Pinned under the scrolling body. */
  footer?: ReactNode;
  /** Max width of the centred sheet on large screens. */
  maxWidth?: number;
  /** Fill most of the screen height (lists, pickers). */
  tall?: boolean;
  /** Body handles its own scrolling (a SheetList or a SheetScroll). */
  noScroll?: boolean;
  /** False while the content is still being made ready. The sheet waits a moment for it before it sets out. */
  ready?: boolean;
  /** What is in it is a secret: when the sheet closes that goes at once, and only the paper takes its time. */
  leavesEmpty?: boolean;
  /**
   * In a browser: draw in the page itself instead of a Modal (SecureSheet sets this). Only for sheets
   * rendered at the app root, as AuthHost's are, so the overlay covers the whole app. On a phone every
   * sheet is drawn in the app's own window (see layers.tsx).
   */
  inWindow?: boolean;
}

export type { SheetProps };

/** Something on screen that can say where it is, such as a View. */
interface Measurable {
  measureInWindow(callback: (x: number, y: number, width: number, height: number) => void): void;
}

const RevealContext = carry(createContext<(target: Measurable | null) => void>(() => undefined));

/**
 * Scrolls the sheet's body so `target` is in view: for content that appears below the fold, like
 * an "are you sure?" under a delete button. Does nothing outside a scrolling sheet.
 */
export function useRevealInSheet(): (target: Measurable | null) => void {
  return useContext(RevealContext);
}

/**
 * How many secure sheets are open. Messages wait while any is (see Toast.tsx). In a browser Modal sheets
 * are not drawn either: they would lie above the page and hide the secure sheet. They come back when it closes.
 */
export const useInWindowSheets = create<{ open: number }>(() => ({ open: 0 }));

/** What `value` was last: a sheet on its way out still shows what it was about. */
export function useLast<T>(value: T | null): T | null {
  const last = useRef(value);
  if (value !== null) last.current = value;
  return last.current;
}

/** The sheet itself takes the focus when it opens, so Enter presses nothing until Tab has chosen something. */
const TAKES_FOCUS = webProps({ tabIndex: -1 });
/** The same, and a dialog by name: in the app's own window there is no Modal around it that says so. */
const OWN_DIALOG = webProps({ tabIndex: -1, role: 'dialog', 'aria-modal': true });

/** Between the sections of a sheet. */
export const SHEET_GAP = IN_DECK ? 18 : 22;

/** Below this window height (a phone on its side) sheets and the pickers in them keep their chrome tight. */
export const SHORT_WINDOW = 480;

/** How far a panel rises while it comes, and falls while it goes. */
const PANEL_RISE = 14;
/** A sheet let go of below this closes; one thrown faster than THROW (dp a second) closes from anywhere. */
const LET_GO = 140;
const THROW = 600;
/** The longest a sheet waits for content that is not ready. */
const READY_WAIT_MS = 120;
/** The strip of paper under the lower end of a sheet, for the moment it has become shorter and glides down. */
const UNDER = 400;

const ANDROID = Platform.OS === 'android';
/** An iPhone says that the keyboard comes, or goes, before it does. The sheet moves along with it then. */
const EARLY = Platform.OS === 'ios';
/** What is pinned under the body of a sheet. Only there it moves by itself. */
const Foot = (EARLY ? Animated.View : View) as typeof Animated.View;
/** By then a body that goes back when the keyboard does is there. */
const BACK_MS = 450;

/** What the body of a sheet and the sheet share, so that one finger can move both. */
interface Held {
  pan: ReturnType<typeof usePanGesture>;
  /** How far the finger has moved the sheet down from its place, in dp. */
  pull: SharedValue<number>;
  /** How far the body is scrolled. */
  scrolled: SharedValue<number>;
  /** The finger has the sheet, or its body. */
  held: SharedValue<boolean>;
  /** It took hold of the sheet outside its body: then the sheet moves, however far the body is scrolled. */
  byHead: SharedValue<boolean>;
  /** On Android: what makes the body under the finger scroll, 0 while there is none. */
  scroller: SharedValue<number>;
  /** On an iPhone: how much of the body is out of sight behind the keyboard, in dp. */
  hidden: number;
}
/** Null where a sheet stays in its place: in a window, and in a browser. */
const HeldContext = createContext<Held | null>(null);

/**
 * The scrolling part of a sheet: while the finger moves the sheet, what is in it keeps still. An Android
 * scroll view goes by where the finger is on itself. When it moves along under the finger that jumps to and
 * fro, and it would throw its content away in the end; so there its part of the touch is over once the sheet
 * moves (`scroller`). Elsewhere it is put back.
 */
function useHeldScroll({ pan, pull, scrolled, held, byHead, scroller, hidden }: Held) {
  const ref = useAnimatedRef<any>();
  /** How far it is scrolled past its own end, over the room there is for the keyboard. */
  const past = useSharedValue(0);
  const gesture = useNativeGesture({
    simultaneousWith: pan,
    onBegin: (e) => {
      'worklet';
      if (ANDROID) scroller.value = e.handlerTag;
    },
  });
  const onScroll = useAnimatedScrollHandler({
    onScroll: (e) => {
      const at = e.contentOffset.y;
      if (held.value && !byHead.value && pull.value > 0 && at > 0) {
        scrollTo(ref, 0, 0, false);
        scrolled.value = 0;
      } else {
        scrolled.value = at;
      }
      if (EARLY) past.value = at - Math.max(0, e.contentSize.height - e.layoutMeasurement.height);
    },
  });
  // It can be scrolled that much further, and the phone itself brings a field into sight by it. The room is there
  // until everything is back in its place, or it would jump.
  const room = useStaying(hidden > 0 ? hidden + AROUND_FIELD : 0, BACK_MS);
  return { ref, gesture, onScroll, past, contentInset: room > 0 ? { bottom: room } : undefined };
}

function HeldScroll({ held, scroll, children, ...props }: ScrollViewProps & { held: Held; scroll?: RefObject<ScrollViewInstance | null> }) {
  const { ref, gesture, onScroll, contentInset } = useHeldScroll(held);
  useEffect(() => {
    if (scroll) scroll.current = ref.current;
  });
  return (
    <GestureDetector gesture={gesture}>
      <Animated.ScrollView {...props} ref={ref} onScroll={onScroll} scrollEventThrottle={16} bounces={false} overScrollMode="never" contentInset={contentInset}>
        {children}
      </Animated.ScrollView>
    </GestureDetector>
  );
}

const AnimatedList = Animated.createAnimatedComponent(FlatList) as unknown as typeof FlatList;

function HeldList<T>({ held, ...props }: FlatListProps<T> & { held: Held }) {
  const { ref, gesture, onScroll, past, contentInset } = useHeldScroll(held);
  const { hidden, scrolled } = held;
  // The keyboard goes, and the end of the list goes down with it.
  useEffect(() => {
    if (EARLY && hidden === 0 && past.value > 0) ref.current?.scrollToOffset({ offset: scrolled.value - past.value, animated: true });
  }, [hidden, past, scrolled, ref]);
  return (
    <GestureDetector gesture={gesture}>
      <AnimatedList {...props} ref={ref} onScroll={onScroll as never} scrollEventThrottle={16} bounces={false} overScrollMode="never" contentInset={contentInset} />
    </GestureDetector>
  );
}

/** The list of a sheet that scrolls by itself (`noScroll`). At its top a pull takes the whole sheet along. */
export function SheetList<T>(props: FlatListProps<T>) {
  const held = useContext(HeldContext);
  return held ? <HeldList {...props} held={held} /> : <FlatList {...props} />;
}

/** The same for a part that is no list. */
export function SheetScroll(props: ScrollViewProps) {
  const held = useContext(HeldContext);
  return held ? <HeldScroll {...props} held={held} /> : <ScrollView {...props} />;
}

export function Sheet({
  visible,
  onClose,
  title,
  subtitle,
  children,
  footer,
  maxWidth = 680,
  tall,
  noScroll,
  ready = true,
  leavesEmpty = false,
  inWindow: inWindowProp = false,
}: SheetProps) {
  // In a browser a sheet opened while a secure sheet is open (its "are you sure?" question, say) belongs
  // to that flow: it is drawn in the page too, above the secure sheet, so it can't be hidden under
  // it. Sheets that were already open before stay hidden until the secure sheet closes.
  const secureOpen = useInWindowSheets((st) => ON_WEB && st.open > 0);
  const openedOverSecure = useRef(false);
  const wasVisible = useRef(false);
  if (visible && !wasVisible.current) openedOverSecure.current = secureOpen && !inWindowProp;
  wasVisible.current = visible;
  const inWindow = inWindowProp || openedOverSecure.current;
  const cw = useColorway();
  const screen = useScreen();
  const insets = useSafeAreaInsets();
  const [mounted, setMounted] = useState(visible);
  const bottomSheet = screen.compact && !IN_DECK;

  /** 0: out of sight. 1: open. */
  const shown = useSharedValue(0);
  /** How far a finger has moved it down from there, in dp. */
  const pull = useSharedValue(0);
  /** The way from open to out of sight, in dp: the height of the sheet. */
  const way = useSharedValue(screen.height);
  const scrolled = useSharedValue(0);
  const held = useSharedValue(false);
  const byHead = useSharedValue(false);
  const scroller = useSharedValue(0);
  /** The height of its head. */
  const head = useSharedValue(0);
  /** Where the sheet and the finger were when the finger got hold of it, and when it last moved. */
  const from = useSharedValue(0);
  const base = useSharedValue(0);
  const movedAt = useSharedValue(0);
  const trail = useSharedValue<Trail>(AT_REST);
  /** Thrown: it goes, and a finger can't catch it any more. The owner hears of it a moment later. */
  const thrown = useSharedValue(false);
  /** It is to be open. It may be closed again before it has set out. */
  const meant = useSharedValue(false);

  // With edge-to-edge Android doesn't make the window smaller for the keyboard, and neither does an
  // iPhone: the sheet makes room for it itself.
  const keyboard = useKeyboardOverlap(mounted);
  const visibleNow = useRef(visible);
  visibleNow.current = visible;
  /** It has begun to come. */
  const came = useRef(false);
  /** It leaves by the finger that threw it, not by the animation for a close button. */
  const left = useRef(false);
  /** It is out of sight, and may be before its owner has said that it is closed. */
  const away = useRef(false);
  const [standing] = useState(() => new Standing());
  const stand = useCallback(() => standing.stand(), [standing]);

  const unmount = useCallback(() => {
    away.current = true;
    if (visibleNow.current) return;
    came.current = false;
    setMounted(false);
  }, []);

  const come = useCallback(() => {
    if (came.current || !visibleNow.current) return;
    came.current = true;
    scheduleOnUI(() => {
      'worklet';
      whenDrawn(meant, () => {
        shown.value = withTiming(1, timings.open, () => {
          scheduleOnRN(stand);
        });
      });
    });
  }, [shown, meant, stand]);

  const comeBack = useCallback(() => {
    left.current = false;
    away.current = false;
    thrown.value = false;
    pull.value = withTiming(0, timings.open);
  }, [thrown, pull]);

  useEffect(() => {
    meant.value = visible;
    if (visible) {
      if (mounted) {
        // It was on its way out: it turns around where it is.
        if (came.current) {
          shown.value = withTiming(1, timings.open, () => {
            scheduleOnRN(stand);
          });
        }
        comeBack();
      } else {
        shown.value = 0;
        pull.value = 0;
        scrolled.value = 0;
        thrown.value = false;
        left.current = false;
        away.current = false;
        standing.reset();
        setMounted(true);
      }
      // The page's own keyboard goes; what is in the sheet asks for it again if it wants it.
      if (!ON_WEB) Keyboard.dismiss();
      return;
    }
    if (!mounted) return;
    // The keyboard goes together with the sheet, not after it.
    if (keyboard.overlap > 0) Keyboard.dismiss();
    if (left.current) {
      if (away.current) unmount();
      return;
    }
    shown.value = withTiming(0, timings.leave, (done) => {
      if (done) scheduleOnRN(unmount);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // It sets out once its height is known and its content is there, or after a moment without it.
  const measured = useRef(false);
  if (!mounted) measured.current = false;
  const readyNow = useRef(ready);
  readyNow.current = ready;
  useEffect(() => {
    if (!mounted || !visible) return;
    if (ready) {
      if (measured.current) come();
      return;
    }
    const timer = setTimeout(come, READY_WAIT_MS);
    return () => clearTimeout(timer);
  }, [mounted, visible, ready, come]);

  // A swipe asks to close; the owner may ask "are you sure?" first and keep the sheet open. Then
  // the sheet comes back instead of staying away. What the owner decided is known once it is drawn.
  const [asked, setAsked] = useState(0);
  const closeFromSwipe = useCallback(() => {
    left.current = true;
    onClose();
    setAsked((n) => n + 1);
  }, [onClose]);
  useEffect(() => {
    if (!asked) return;
    const timer = setTimeout(() => {
      if (visibleNow.current) comeBack();
    }, 50);
    return () => clearTimeout(timer);
  }, [asked, comeBack]);

  const pan = usePanGesture({
    enabled: !IN_DECK && visible,
    // Down only: what goes up belongs to the content.
    activeOffsetY: [-10000, 8],
    failOffsetX: [-24, 24],
    onBegin: (e) => {
      'worklet';
      byHead.value = e.y < head.value;
    },
    onActivate: (e) => {
      'worklet';
      if (thrown.value) return;
      if (ANDROID) byHead.value = scroller.value === 0;
      // Also while it is still moving: the finger has it at once, where it is.
      const at = bottomSheet ? (1 - shown.value) * way.value + pull.value : pull.value;
      cancelAnimation(pull);
      if (bottomSheet && shown.value < 1) {
        cancelAnimation(shown);
        shown.value = 1;
      }
      pull.value = Math.max(0, at);
      from.value = pull.value;
      base.value = e.translationY;
      trail.value = AT_REST;
      held.value = true;
    },
    onUpdate: (e) => {
      'worklet';
      movedAt.value = Date.now();
      trail.value = follow(trail.value, e.translationY);
      if (!held.value) return;
      if (!byHead.value && scrolled.value > 0 && pull.value <= 0) {
        // The content still has some way to its top: from there on the sheet follows.
        from.value = 0;
        base.value = e.translationY;
        return;
      }
      pull.value = Math.max(0, from.value + e.translationY - base.value);
      if (pull.value > 0 && scroller.value > 0) {
        GestureStateManager.fail(scroller.value);
        scroller.value = 0;
      }
    },
    onDeactivate: (e) => {
      'worklet';
      if (!held.value) return;
      held.value = false;
      if (pull.value <= 0) return;
      // A finger that rested before it let go throws nothing, nor does one that the system took away.
      const rested = Date.now() - movedAt.value > 90;
      const speed = e.canceled || rested ? 0 : speedOf(e.velocityY, follow(trail.value, e.translationY));
      const goes = !e.canceled && (speed > THROW || (pull.value > Math.min(LET_GO, way.value * 0.35) && speed > -200));
      if (!goes) {
        pull.value = loose(0, speed);
        return;
      }
      thrown.value = true;
      scheduleOnRN(closeFromSwipe);
      pull.value = loose(way.value, Math.max(0, speed), (done) => {
        'worklet';
        if (done) scheduleOnRN(unmount);
      });
    },
    onFinalize: () => {
      'worklet';
      scroller.value = 0;
    },
  });

  const backdrop = useAnimatedStyle(() => ({ opacity: shown.value * (1 - Math.min(1, Math.max(0, pull.value) / way.value)) }));
  const card = useAnimatedStyle(() =>
    bottomSheet
      ? { transform: [{ translateY: (1 - shown.value) * way.value + pull.value }] }
      : { opacity: Math.min(1, shown.value * 1.6), transform: [{ translateY: (1 - shown.value) * PANEL_RISE + pull.value }] },
  );

  const coveredBySecureSheet = secureOpen && !inWindow;
  const keyboardLayer = useKeyboardLayer(mounted && visible, inWindow, onClose);

  const scrollRef = useRef<ScrollViewInstance>(null);
  const scrollMemory = useRef(new KeyboardScrollMemory());
  /** How much of the body is out of sight behind the keyboard. */
  const hiddenNow = useRef(0);
  /** The keyboard has just come, and the focused field is about to be brought into view for that. */
  const making = useRef(false);
  /** Where a finger last came down on the body, and how far that was scrolled then. */
  const touch = useRef({ y: 0, offset: 0 });
  /** Brings the field that is typed in into sight, above the keyboard. */
  const showField = useCallback(() => {
    const offset = scrolled.value;
    // Android itself looks after the line with the cursor.
    const touched = EARLY ? touch.current.y + touch.current.offset - offset : undefined;
    measure(scrollRef.current, TextInput.State.currentlyFocusedInput(), hiddenNow.current, (room, field) => {
      scrollMemory.current.fieldChanged(field.bottom - field.top);
      scrollBy(scrollRef.current, offset, scrollToShow(room, field, touched), true);
    });
  }, [scrolled]);
  useEffect(() => {
    if (ON_WEB) return;
    // The phone is being turned: the keyboard is told where it will be, and the sheet does not lie there yet.
    if (EARLY && keyboard.up && keyboard.overlap === 0) return;
    const back = scrollMemory.current.overlapChanged(keyboard.overlap, scrolled.value);
    // On an iPhone the body goes along with the keyboard. Elsewhere the sheet has to be laid out in less room first.
    const wait = EARLY ? 0 : 80;
    // The keyboard hid: put the body back where it was before it came up (usually the top).
    if (back) {
      if (!visibleNow.current) return;
      const timer = setTimeout(() => scrollRef.current?.scrollTo({ y: back.restoreTo, animated: true }), wait);
      return () => clearTimeout(timer);
    }
    making.current = keyboard.overlap > 0;
    if (!making.current) return;
    // Bring the focused field into view, above the keyboard.
    const timer = setTimeout(() => {
      making.current = false;
      showField();
    }, wait);
    return () => clearTimeout(timer);
  }, [keyboard.overlap, keyboard.up, scrolled, showField]);
  // What is pinned under the body grows when it has words to choose from. That takes room from the body while someone types in it.
  const onBodyLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const lower = scrollMemory.current.heightChanged(e.nativeEvent.layout.height);
      if (lower && !making.current) showField();
    },
    [showField],
  );
  const reveal = useCallback(
    (target: Measurable | null) => {
      const offset = scrolled.value;
      measure(scrollRef.current, target, hiddenNow.current, (room, place) => scrollBy(scrollRef.current, offset, scrollToShow(room, place), true));
    },
    [scrolled],
  );
  const onIphone = useMemo<ScrollViewProps | null>(
    () =>
      EARLY
        ? {
            onTouchStart: (e: GestureResponderEvent) => {
              touch.current = { y: e.nativeEvent.pageY, offset: scrolled.value };
            },
            // The phone says that the keyboard comes before it says for which field.
            onFocus: () => {
              if (visibleNow.current && scrollMemory.current.typing) showField();
            },
            // New lines make a field longer. The body goes along, or they would be written behind the keyboard.
            onContentSizeChange: () => {
              if (!visibleNow.current || !scrollMemory.current.typing) return;
              const offset = scrolled.value;
              measure(scrollRef.current, TextInput.State.currentlyFocusedInput(), hiddenNow.current, (room, field) => {
                scrollBy(scrollRef.current, offset, scrollToFollow(room, field, scrollMemory.current.fieldChanged(field.bottom - field.top)), false);
              });
            },
          }
        : null,
    [scrolled, showField],
  );

  // A phone on its side: less space kept above the sheet and in its header.
  const short = screen.height < SHORT_WINDOW;
  const topGap = short ? 8 : 24;
  // Bottom sheets span the window, so in landscape they keep clear of a notch or camera cutout.
  const sidePad = bottomSheet ? 18 : IN_DECK ? (screen.compact ? 16 : 22) : 26;
  // Between a panel and the edge of the window, its frame included.
  const around = IN_DECK && screen.compact ? 14 : 24;
  // In the window of the deck a panel also keeps clear of the row with the window buttons.
  const above = IN_DECK ? Math.max(around, insets.top + 12) : around;
  const sides = bottomSheet ? { paddingLeft: sidePad + insets.left, paddingRight: sidePad + insets.right } : { paddingHorizontal: sidePad };

  // The keyboard lifts the whole sheet by its transform, as far as there is room above it. What still lies
  // behind the keyboard then stays empty (`blank`). So nothing is laid out anew for a sheet that fits, and the
  // upper edge of a tall one never moves. On an iPhone nothing is laid out anew at all: the body goes on behind
  // the keyboard, and what is pinned under it is carried up over it (`rise`).
  const layerHeight = keyboard.layerHeight || screen.height;
  const tallest = bottomSheet ? layerHeight - insets.top - topGap : Math.min(layerHeight * 0.88, layerHeight - around - above);
  const covered = bottomSheet ? Math.max(0, keyboard.overlap - insets.bottom) : keyboard.overlap;
  /** Its height without the keyboard, and what of it stands above and under the body. */
  const stood = useRef(0);
  const headStood = useRef(0);
  const footStood = useRef(0);
  const { most, lift, blank, over, rise, hidden } = bottomSheet
    ? sheetRoom({ tallest, covered, stood: stood.current, head: headStood.current, foot: footer ? footStood.current : 0, bar: insets.bottom, early: EARLY })
    : { most: covered > 0 ? Math.max(120, tallest - covered) : tallest, lift: covered / 2, blank: 0, over: 0, rise: 0, hidden: 0 };
  hiddenNow.current = hidden;
  // The keyboard goes: the sheet keeps its height until it is down, whatever comes into it, so its upper edge goes
  // only one way.
  const kept = useStaying(over > 0 ? most : 0, BACK_MS);
  const lifted = useSharedValue(0);
  const carried = useSharedValue(0);
  useEffect(() => {
    if (EARLY) {
      lifted.value = withSpring(-lift, springs.keyboard);
      carried.value = withSpring(-rise, springs.keyboard);
    } else lifted.value = withTiming(-lift, timings.open);
  }, [lift, rise, lifted, carried]);
  const place = useAnimatedStyle(() => ({ transform: [{ translateY: lifted.value }] }));
  const foot = useAnimatedStyle(() => ({ transform: [{ translateY: carried.value }] }));

  const share = useMemo<Held>(() => ({ pan, pull, scrolled, held, byHead, scroller, hidden }), [pan, pull, scrolled, held, byHead, scroller, hidden]);

  if (!mounted || coveredBySecureSheet) return null;

  const onCardLayout = (e: LayoutChangeEvent) => {
    const { height } = e.nativeEvent.layout;
    if (keyboard.overlap === 0) stood.current = height;
    way.value = height;
    measured.current = true;
    if (readyNow.current) come();
  };

  const header = (
    <View onLayout={(e) => (head.value = headStood.current = e.nativeEvent.layout.height)} style={[{ paddingTop: bottomSheet ? (short ? 6 : 8) : IN_DECK ? 12 : 18, paddingBottom: IN_DECK ? 10 : 12 }, sides]}>
      {bottomSheet ? (
        <View style={{ alignSelf: 'center', width: 32, height: 3, borderRadius: 1.5, backgroundColor: cw.lineQuiet, marginBottom: short ? 6 : 12 }} />
      ) : null}
      {title ? (
        // The close sign has no plate, so its own margin reaches into the sheet's.
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginRight: -10 }}>
          <View style={{ flex: 1, gap: IN_DECK ? 2 : 4, minHeight: TOUCH, justifyContent: 'center' }}>
            <Text variant="title" accessibilityRole="header">
              {title}
            </Text>
            {subtitle ? <Text tone="dim">{subtitle}</Text> : null}
          </View>
          <IconButton icon="x" label="Close" onPress={onClose} />
        </View>
      ) : null}
    </View>
  );

  const bodyPad = sides;
  const inkGone = leavesEmpty && !visible ? styles.gone : null;
  const scrolling: ScrollViewProps = {
    style: [{ flexGrow: tall || over > 0 ? 1 : 0, flexShrink: 1 }, inkGone],
    contentContainerStyle: [bodyPad, { paddingTop: 2, paddingBottom: 8, gap: SHEET_GAP }],
    keyboardShouldPersistTaps: 'handled',
    onLayout: ON_WEB ? undefined : onBodyLayout,
    ...onIphone,
    // A mouse needs to see that there is more, and something to drag.
    showsVerticalScrollIndicator: IN_DECK,
  };
  const content = <RevealContext.Provider value={reveal}>{children}</RevealContext.Provider>;
  /** Empty paper under the last thing in the sheet. */
  const end = insets.bottom + 12;
  // What is carried up has paper under it all the way down, so that no body shows between it and the keyboard.
  const carriedUp = EARLY && bottomSheet ? [{ backgroundColor: cw.card, paddingBottom: end + UNDER, marginBottom: -end - UNDER }, foot] : null;

  const paper = (
    <Animated.View
      ref={keyboardLayer}
      onLayout={onCardLayout}
      accessibilityViewIsModal
      {...(inWindow ? OWN_DIALOG : TAKES_FOCUS)}
      style={[
        bottomSheet
          ? {
              maxHeight: most,
              height: tall ? most : kept > 0 ? kept : undefined,
              paddingBottom: end + blank,
            }
          : {
              width: '100%',
              maxWidth,
              maxHeight: most,
              height: tall ? Math.min(layerHeight * 0.84, most, IN_DECK ? 860 : Infinity) : undefined,
              paddingBottom: IN_DECK ? sidePad - 4 : 24,
            },
        styles.quietFocus,
        card,
      ]}
    >
      <PanelFace attached={bottomSheet} />
      {bottomSheet ? <View pointerEvents="none" style={[styles.under, { backgroundColor: cw.card }]} /> : null}
      {ON_WEB ? <GestureDetector gesture={pan}>{header}</GestureDetector> : header}
      {noScroll ? (
        <View style={[{ flex: 1 }, bodyPad, inkGone]}>{children}</View>
      ) : ON_WEB ? (
        <ScrollView
          ref={scrollRef}
          onScroll={(e) => {
            scrolled.value = e.nativeEvent.contentOffset.y;
          }}
          scrollEventThrottle={32}
          {...scrolling}
        >
          {content}
        </ScrollView>
      ) : (
        <HeldScroll held={share} scroll={scrollRef} {...scrolling}>
          {content}
        </HeldScroll>
      )}
      {footer ? (
        <Foot onLayout={carriedUp ? (e) => (footStood.current = e.nativeEvent.layout.height - UNDER) : undefined} style={[bodyPad, { paddingTop: 16 }, carriedUp]}>
          {footer}
        </Foot>
      ) : null}
    </Animated.View>
  );

  const layer = (
    <StandsContext.Provider value={standing}>
      <HeldContext.Provider value={ON_WEB ? null : share}>
        <View style={styles.layer} onLayout={keyboard.onLayout}>
          <Animated.View style={[StyleSheet.absoluteFill, backdrop]}>
            <Backdrop color={cw.veil} label="Close" onClose={onClose} />
          </Animated.View>
          <Animated.View
            style={[
              StyleSheet.absoluteFill,
              bottomSheet ? { justifyContent: 'flex-end' } : { alignItems: 'center', justifyContent: 'center', padding: around, paddingTop: above },
              place,
            ]}
            pointerEvents="box-none"
          >
            {ON_WEB ? paper : <GestureDetector gesture={pan}>{paper}</GestureDetector>}
          </Animated.View>
          {/* On its way out it takes no more orders, and the second tap of a double one doesn't fall through to what is below. */}
          {visible ? null : <View style={StyleSheet.absoluteFill} />}
        </View>
      </HeldContext.Provider>
    </StandsContext.Provider>
  );
  if (!ON_WEB) return <InLayer onBack={visible ? onClose : null}>{layer}</InLayer>;
  // A browser's gestures need a root of their own inside a Modal.
  const root = <GestureHandlerRootView style={inWindow ? [StyleSheet.absoluteFill, styles.inWindow] : styles.layer}>{layer}</GestureHandlerRootView>;
  if (inWindow) return root;
  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose}>
      {root}
    </Modal>
  );
}

/**
 * How much of the sheet's layer the keyboard covers, from the keyboard's top edge on screen and
 * the layer's height (the layer fills the app window from its top). Measured rather than assumed,
 * so it is right whether or not the system also resized the window.
 */
function useKeyboardOverlap(active: boolean): { up: boolean; overlap: number; layerHeight: number; onLayout: (e: LayoutChangeEvent) => void } {
  const [keyboardTop, setKeyboardTop] = useState<number | null>(null);
  const [layerHeight, setLayerHeight] = useState(0);
  useEffect(() => {
    if (!active || ON_WEB) return;
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', (e) => setKeyboardTop(e.endCoordinates.screenY));
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setKeyboardTop(null));
    return () => {
      show.remove();
      hide.remove();
      setKeyboardTop(null);
    };
  }, [active]);
  const onLayout = useCallback((e: LayoutChangeEvent) => setLayerHeight(e.nativeEvent.layout.height), []);
  const overlap = active && keyboardTop !== null && layerHeight > 0 ? Math.max(0, Math.round(layerHeight - keyboardTop)) : 0;
  return { up: keyboardTop !== null, overlap, layerHeight, onLayout };
}

/** `value`, and when it has become 0 still the last one for `ms`. */
function useStaying(value: number, ms: number): number {
  const [last, setLast] = useState(value);
  useEffect(() => {
    if (value === last) return;
    if (value > 0) {
      setLast(value);
      return;
    }
    const timer = setTimeout(() => setLast(0), ms);
    return () => clearTimeout(timer);
  }, [value, last, ms]);
  return value > 0 ? value : last;
}

/** Finds out where a field stands in the window, and the room for it in the scroll view around it. The last `hidden` dp of that are out of sight. */
function measure(scroll: ScrollViewInstance | null, field: Measurable | null | undefined, hidden: number, then: (room: Span, field: Span) => void): void {
  if (!scroll || !field) return;
  scroll.measureInWindow((_x, top, _width, height) => {
    if (height <= hidden) return;
    field.measureInWindow((_fx, y, _fw, h) => then({ top, bottom: top + height - hidden }, { top: y, bottom: y + h }));
  });
}

function scrollBy(scroll: ScrollViewInstance | null, offset: number, by: number, animated: boolean): void {
  if (by !== 0) scroll?.scrollTo({ y: Math.max(0, offset + by), animated });
}

const styles = StyleSheet.create({
  layer: { flex: 1 },
  gone: { opacity: 0 },
  // In a browser: above the app's other root views; toasts and notices are drawn after AuthHost and stay on top.
  inWindow: { zIndex: 1000, elevation: 1000 },
  // It is the place to start from, not something to press: no ring.
  quietFocus: { outlineWidth: 0 },
  under: { position: 'absolute', left: 0, right: 0, top: '100%', height: UNDER },
});

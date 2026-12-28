/** Pieces the transfer screens share: the progress line, a file's name and size, and the sheets' open state. */
import { useEffect } from 'react';
import { PixelRatio, StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { create } from 'zustand';

import { transferStore } from '../../transfer/app';
import type { TransferView } from '../../transfer/controller';
import { sizeWords } from '../../transfer/words';
import { Text } from '../../ui/Text';
import { useColorway } from '../../ui/theme';
import { ROW_PAD } from '../settings/rows';
import { nameParts, partOf, type RowView } from './view';

/** Which transfer sheets are open; the header's indicator and the computer sheet open the list. */
export const useTransferUi = create<{ listOpen: boolean; openList: () => void; closeList: () => void }>()((set) => ({
  listOpen: false,
  openList: () => set({ listOpen: true }),
  closeList: () => set({ listOpen: false }),
}));

const TRACK_HEIGHT = 2;
/** The phone says about this often how far a file is, in ms; after a longer silence the line takes at most `LONGEST`. */
const USUAL = 250;
const LONGEST = 1000;

/**
 * One thin line, filled from the left: sand while a file is under way, green once it is there, grey where it stopped.
 *
 * While files move it runs on evenly from one message to the next, on the UI thread and without drawing
 * anything else anew. It goes by whole points of the screen: what nobody could see isn't drawn. `part` (0 to
 * 1) stays the same function for as long as the line is there. While it `rests` it stands still.
 */
export function ProgressLine({ part, way, rests = false }: { part: (view: TransferView) => number; way: RowView['way']; rests?: boolean }) {
  const cw = useColorway();
  const color = { 'under-way': cw.going, done: cw.art.done, stopped: cw.lineStrong }[way];
  const done = useSharedValue(part(transferStore.getState()));
  const points = useSharedValue(0);
  const moves = way === 'under-way';
  useEffect(() => {
    if (rests) return;
    let last = part(transferStore.getState());
    let at = Date.now();
    done.value = last;
    if (!moves) return;
    return transferStore.subscribe((view) => {
      const now = part(view);
      if (now === last) return;
      const silence = Date.now() - at;
      // Fewer bytes than before: another file is meant, or this one began again.
      done.value = now < last ? now : withTiming(now, { duration: Math.min(LONGEST, Math.max(USUAL, silence)), easing: Easing.linear });
      last = now;
      at += silence;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moves, rests]);
  const filled = useAnimatedStyle(() => ({
    transform: [{ scaleX: points.value > 0 ? Math.round(done.value * points.value) / points.value : done.value }],
  }));
  return (
    <View
      onLayout={(e) => {
        points.value = PixelRatio.getPixelSizeForLayoutSize(e.nativeEvent.layout.width);
      }}
      style={{ height: TRACK_HEIGHT, backgroundColor: cw.line }}
    >
      <Animated.View style={[styles.filled, { backgroundColor: color }, filled]} />
    </View>
  );
}

const styles = StyleSheet.create({ filled: { height: TRACK_HEIGHT, transformOrigin: 'left' } });

/** The line under a transfer, with its state for screen readers. */
export function ProgressTrack({ transferId, progress, way, label }: { transferId: string; progress: number; way: RowView['way']; label: string }) {
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: Math.round(progress * 100) }}>
      <ProgressLine part={(view) => partOf(view.rows.find((row) => row.transferId === transferId))} way={way} />
    </View>
  );
}

/** A file's name on one line. A long one is cut in the middle, so its ending stays. */
export function FileName({ name }: { name: string }) {
  const [start, end] = nameParts(name);
  if (!end) return <Text variant="subhead" numberOfLines={1}>{name}</Text>;
  return (
    <View accessible accessibilityLabel={name} style={{ flexDirection: 'row' }}>
      <Text variant="subhead" numberOfLines={1} style={{ flexShrink: 1 }}>
        {start}
      </Text>
      <Text variant="subhead" numberOfLines={1} style={{ flexShrink: 0 }}>
        {end}
      </Text>
    </View>
  );
}

/** The last row of a long list: how many more there are. */
export function MoreRow({ count }: { count: number }) {
  return (
    <View style={{ paddingHorizontal: ROW_PAD, paddingVertical: 12 }}>
      <Text variant="label" tone="dim">
        {`and ${count.toLocaleString('en-US')} more`}
      </Text>
    </View>
  );
}

/** A file's name and its size. */
export function FileLine({ name, size }: { name: string; size: number }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 12 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <FileName name={name} />
      </View>
      <Text variant="label" tone="dim" style={{ flexShrink: 0 }}>
        {sizeWords(size)}
      </Text>
    </View>
  );
}

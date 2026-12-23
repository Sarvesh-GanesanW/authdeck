/** Pieces the transfer screens share: the progress line, a file's name and size, and the sheets' open state. */
import { View } from 'react-native';
import { create } from 'zustand';

import { sizeWords } from '../../transfer/words';
import { Text } from '../../ui/Text';
import { useColorway } from '../../ui/theme';
import type { RowView } from './view';

/** Which transfer sheets are open; the header's indicator and the computer sheet open the list. */
export const useTransferUi = create<{ listOpen: boolean; openList: () => void; closeList: () => void }>()((set) => ({
  listOpen: false,
  openList: () => set({ listOpen: true }),
  closeList: () => set({ listOpen: false }),
}));

const TRACK_HEIGHT = 2;

/** One thin line, filled from the left: sand while a file is under way, green once it is there, grey where it stopped. */
export function ProgressLine({ percent, way }: { percent: number; way: RowView['way'] }) {
  const cw = useColorway();
  const color = { 'under-way': cw.art.way, done: cw.art.done, stopped: cw.lineStrong }[way];
  return (
    <View style={{ height: TRACK_HEIGHT, backgroundColor: cw.line }}>
      <View style={{ width: `${percent}%`, height: TRACK_HEIGHT, backgroundColor: color }} />
    </View>
  );
}

/** The line under a transfer, with its state for screen readers. */
export function ProgressTrack({ progress, way, label }: { progress: number; way: RowView['way']; label: string }) {
  const percent = Math.round(Math.max(0, Math.min(1, progress)) * 100);
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: percent }}>
      <ProgressLine percent={percent} way={way} />
    </View>
  );
}

/** The end of a long name that always stays in sight: the last letters and the ending that says what it is. */
const NAME_END = 12;

/** A file's name on one line. A long one is cut in the middle, so its ending stays. */
export function FileName({ name }: { name: string }) {
  const letters = [...name];
  if (letters.length <= NAME_END * 2) return <Text variant="subhead" numberOfLines={1}>{name}</Text>;
  return (
    <View accessible accessibilityLabel={name} style={{ flexDirection: 'row' }}>
      <Text variant="subhead" numberOfLines={1} style={{ flexShrink: 1 }}>
        {letters.slice(0, -NAME_END).join('')}
      </Text>
      <Text variant="subhead" numberOfLines={1} style={{ flexShrink: 0 }}>
        {letters.slice(-NAME_END).join('')}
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

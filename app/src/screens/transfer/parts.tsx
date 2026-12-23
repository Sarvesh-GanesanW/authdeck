/** Pieces the transfer screens share: the progress track, a file line, and the sheets' open state. */
import { View } from 'react-native';
import { create } from 'zustand';

import { Text } from '../../ui/Text';
import { useColorway } from '../../ui/theme';
import { Shape, SunkenFace, VOXEL } from '../../ui/voxel';
import { sizeWords } from '../../transfer/words';

/** Which transfer sheets are open; the header's indicator and the computer sheet open the list. */
export const useTransferUi = create<{ listOpen: boolean; openList: () => void; closeList: () => void }>()((set) => ({
  listOpen: false,
  openList: () => set({ listOpen: true }),
  closeList: () => set({ listOpen: false }),
}));

const TRACK_HEIGHT = 3 * VOXEL;

/** A sunken groove filled from the left in the accent colour, snapped to whole voxels. */
export function ProgressTrack({ progress, label }: { progress: number; label: string }) {
  const cw = useColorway();
  const percent = Math.round(Math.max(0, Math.min(1, progress)) * 100);
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: percent }}
      style={{ height: TRACK_HEIGHT, flexDirection: 'row' }}
    >
      <SunkenFace color={cw.plate} lip={cw.lip} lipDepth={VOXEL / 2} />
      {percent > 0 ? (
        <View style={{ width: `${percent}%`, minWidth: 2 * VOXEL, height: TRACK_HEIGHT }}>
          <Shape steps={1} color={cw.caps.a.top} />
          <Shape steps={1} color={cw.caps.a.shade} inset={{ top: TRACK_HEIGHT - VOXEL }} />
        </View>
      ) : null}
    </View>
  );
}

/** A file's name, kept to one line with the middle cut so the extension stays, and its size. */
export function FileLine({ name, size }: { name: string; size: number }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 12 }}>
      <Text weight="medium" numberOfLines={1} ellipsizeMode="middle" style={{ flex: 1, minWidth: 0 }}>
        {name}
      </Text>
      <Text variant="label" tone="dim" style={{ flexShrink: 0 }}>
        {sizeWords(size)}
      </Text>
    </View>
  );
}

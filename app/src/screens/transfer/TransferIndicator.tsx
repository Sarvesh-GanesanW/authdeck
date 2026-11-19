/**
 * A header button that shows while files are moving: an arrow for the direction and a thin bar for
 * how far they are together. It opens the transfer list.
 */
import { View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { haptics } from '../../lib/haptics';
import { useTransfers } from '../../transfer/app';
import { Glyph } from '../../ui/Icon';
import { useColorway } from '../../ui/theme';
import { VOXEL } from '../../ui/voxel';
import { HeaderButton } from '../deck/HeaderButton';
import { useTransferUi } from './parts';
import { activeRows, overallProgress } from './view';

export function TransferIndicator({ compact }: { compact: boolean }) {
  const cw = useColorway();
  const active = useTransfers(useShallow((view) => activeRows(view.rows)));
  if (active.length === 0) return null;
  const progress = overallProgress(active);
  const downloading = active.some((row) => row.direction === 'download');
  const uploading = active.some((row) => row.direction === 'upload');
  const glyph = downloading && !uploading ? 'download' : 'upload';
  const percent = Math.round(progress * 100);
  const files = active.length === 1 ? '1 file' : `${active.length} files`;
  return (
    <HeaderButton
      label="Transfers"
      accessibilityLabel={`Transfers: ${files} moving, ${percent} percent. Open the list`}
      compact={compact}
      iconOnly
      onPress={() => {
        haptics.tick();
        useTransferUi.getState().openList();
      }}
    >
      <View style={{ alignItems: 'center', gap: 2 }}>
        <Glyph name={glyph} size={24} color={cw.text} />
        <View style={{ width: 24, height: VOXEL / 2, backgroundColor: cw.line }}>
          <View style={{ width: `${percent}%`, height: VOXEL / 2, backgroundColor: cw.caps.a.top }} />
        </View>
      </View>
    </HeaderButton>
  );
}

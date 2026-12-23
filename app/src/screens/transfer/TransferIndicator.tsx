/**
 * A header button that shows while files are moving: an arrow for the direction and a thin line for
 * how far they are together. It opens the transfer list.
 */
import { View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { haptics } from '../../lib/haptics';
import { useTransfers } from '../../transfer/app';
import { Glyph } from '../../ui/Icon';
import { useColorway } from '../../ui/theme';
import { HeaderButton, headerMetrics } from '../deck/HeaderButton';
import { ProgressLine, useTransferUi } from './parts';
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
      <View style={{ alignItems: 'center', gap: 4 }}>
        <Glyph name={glyph} size={headerMetrics(compact).icon - 2} color={cw.text} />
        <View style={{ width: 22 }}>
          <ProgressLine percent={percent} way="under-way" />
        </View>
      </View>
    </HeaderButton>
  );
}

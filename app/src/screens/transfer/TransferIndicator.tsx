/**
 * A header button that shows while files move or wait to: an arrow for the direction and a thin line
 * for how far the moving ones are together. It opens the transfer list.
 */
import { View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { haptics } from '../../lib/haptics';
import { useTransfers } from '../../transfer/app';
import { Glyph } from '../../ui/Icon';
import { useColorway } from '../../ui/theme';
import { HeaderButton, headerMetrics } from '../deck/HeaderButton';
import { ProgressLine, useTransferUi } from './parts';
import { signOf } from './view';

export function TransferIndicator({ compact }: { compact: boolean }) {
  const cw = useColorway();
  const sign = useTransfers(useShallow(signOf));
  if (!sign) return null;
  return (
    <HeaderButton
      label="Transfers"
      accessibilityLabel={`Transfers: ${sign.words}. Open the list`}
      compact={compact}
      iconOnly
      onPress={() => {
        haptics.tick();
        useTransferUi.getState().openList();
      }}
    >
      <View style={{ alignItems: 'center', gap: 4 }}>
        <Glyph name={sign.glyph} size={headerMetrics(compact).icon - 2} color={cw.text} />
        <View style={{ width: 22 }}>
          <ProgressLine percent={sign.percent} way="under-way" />
        </View>
      </View>
    </HeaderButton>
  );
}

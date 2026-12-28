/**
 * A header button that shows while files move or wait to: an arrow for the direction and a thin line
 * for how far the moving ones are together. It opens the transfer list.
 */
import { View } from 'react-native';

import { haptics } from '../../lib/haptics';
import { Glyph } from '../../ui/Icon';
import { Appear } from '../../ui/moves';
import { useColorway } from '../../ui/theme';
import { HeaderButton, headerMetrics } from '../deck/HeaderButton';
import { useCalmly } from './follow';
import { ProgressLine, useTransferUi } from './parts';
import { activeRows, overallProgress, signOf } from './view';

type Sign = ReturnType<typeof signOf>;

/** The sign itself stays; only its words, for screen readers, are others. */
const sameSign = (shown: Sign, now: Sign) => shown?.glyph === now?.glyph;

export function TransferIndicator({ compact }: { compact: boolean }) {
  const cw = useColorway();
  const sign = useCalmly(signOf, sameSign);
  const listOpen = useTransferUi((s) => s.listOpen);
  if (!sign) return null;
  return (
    <Appear>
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
            {/* The open list lies over it and shows the same. */}
            <ProgressLine part={(view) => overallProgress(activeRows(view.rows))} way="under-way" rests={listOpen} />
          </View>
        </View>
      </HeaderButton>
    </Appear>
  );
}

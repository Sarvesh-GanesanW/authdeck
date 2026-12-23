/** The notice about keys on this computer: once before the first setup, and from Settings. */
import { useState } from 'react';
import { View } from 'react-native';

import type { DeckPlatform } from '../../platform/deckBridge';
import { GhostButton, PrimaryButton } from '../../ui/controls';
import { Sheet } from '../../ui/Sheet';
import { Text } from '../../ui/Text';
import { KEYS_NOTICE_TITLE, keysNotice } from './deckWords';
import { keysNoticeSheet, useKeysNotice } from './setupGate';

export function KeysNoticeSheet({ platform }: { platform: DeckPlatform }) {
  const open = useKeysNotice((s) => s.open);
  // Keeps the buttons it opened with while it slides away.
  const [firstTime, setFirstTime] = useState(false);
  if (open && open.firstTime !== firstTime) setFirstTime(open.firstTime);
  const footer = firstTime ? (
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <GhostButton grow label="Cancel" onPress={() => keysNoticeSheet.close(false)} />
      <PrimaryButton grow label="I understand" onPress={() => keysNoticeSheet.close(true)} />
    </View>
  ) : (
    <PrimaryButton label="Close" onPress={() => keysNoticeSheet.close(false)} />
  );
  return (
    <Sheet visible={open !== null} onClose={() => keysNoticeSheet.close(false)} title={KEYS_NOTICE_TITLE} maxWidth={560} footer={footer}>
      {keysNotice(platform).map((paragraph, i) => (
        <Text key={i} tone={i === 0 ? undefined : 'dim'}>
          {paragraph}
        </Text>
      ))}
    </Sheet>
  );
}

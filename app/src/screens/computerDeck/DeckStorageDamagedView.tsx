/**
 * The whole deck when its sealed storage in AuthDeck Agent is damaged: nothing else can work, so
 * it says so and offers Try again and Reset deck. Try again reads the record once more and leaves
 * this screen when it opens now. Reset deck: AuthDeck Agent asks in a system dialog first; on yes
 * it forgets the deck's storage and closes the deck (AuthDeck Agent's window shows), on no the deck stays here.
 */
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { haptics } from '../../lib/haptics';
import { type DeckBridge, DECK_STORAGE_DAMAGED_MESSAGE, deckBridgeErrorCode } from '../../platform/deckBridge';
import { askDeckReset, retryDeckStorage } from '../../platform/deckStorageDamaged';
import { GhostButton, PrimaryButton } from '../../ui/controls';
import { Text } from '../../ui/Text';
import { useColorway, useScreen } from '../../ui/theme';
import { Notice } from '../authflows/parts';
import { BrandMark } from '../pair/ComputerTile';

const ASK_FAILED = "AuthDeck Agent couldn't ask to reset the deck. Use Reset deck on the deck's row in the AuthDeck Agent window instead.";
const STILL_DAMAGED = "The deck's storage still can't be opened. Reset the deck, or put back a copy of its storage and try again.";
const RETRY_FAILED = "AuthDeck Agent couldn't read the deck's storage just now. Try again in a moment.";

export function DeckStorageDamaged({ bridge }: { bridge: DeckBridge }) {
  const cw = useColorway();
  const screen = useScreen();
  const insets = useSafeAreaInsets();
  const [asking, setAsking] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const retry = async () => {
    setRetrying(true);
    setError(null);
    try {
      // When the record opens now, this screen goes away (App reads the flag it clears).
      await retryDeckStorage(bridge);
    } catch (err) {
      haptics.error();
      console.warn('deck storage retry:', err instanceof Error ? err.message : String(err));
      setError(deckBridgeErrorCode(err) === 'storage-damaged' ? STILL_DAMAGED : RETRY_FAILED);
    } finally {
      setRetrying(false);
    }
  };

  const reset = async () => {
    setAsking(true);
    setError(null);
    try {
      // On yes, AuthDeck Agent resets the deck and closes this window; there is nothing to do here.
      await askDeckReset(bridge);
    } catch (err) {
      haptics.error();
      console.warn('deck reset:', err instanceof Error ? err.message : String(err));
      setError(ASK_FAILED);
    } finally {
      setAsking(false);
    }
  };

  const large = !screen.compact;
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: cw.case }}
      contentContainerStyle={{
        flexGrow: 1,
        justifyContent: 'center',
        paddingTop: insets.top + 32,
        paddingBottom: insets.bottom + 32,
        paddingHorizontal: large ? 64 : 22,
      }}
    >
      <View style={{ width: '100%', maxWidth: 560, alignSelf: 'center', gap: large ? 32 : 22 }}>
        <BrandMark large={large} />
        <Text variant="display" accessibilityRole="header" style={large ? { fontSize: 44, lineHeight: 48 } : { fontSize: 30, lineHeight: 34 }}>
          The deck can't open its storage
        </Text>
        <Text variant={large ? 'lead' : 'body'} tone="dim">
          {DECK_STORAGE_DAMAGED_MESSAGE}
        </Text>
        <Text tone="dim">
          Resetting forgets the deck's 2FA vault, env set keys and settings on this computer, and unpairs it. AuthDeck Agent asks you to confirm first.
        </Text>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
          <PrimaryButton label="Try again" busy={retrying} disabled={retrying || asking} onPress={() => void retry()} />
          <GhostButton label="Reset deck" icon="reload" disabled={asking || retrying} onPress={() => void reset()} />
        </View>
      </View>
    </ScrollView>
  );
}

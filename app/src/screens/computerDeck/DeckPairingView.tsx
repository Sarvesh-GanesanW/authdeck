/**
 * The computer deck's pairing view: it pairs with the agent in AuthDeck Agent with nothing to
 * type, so there is no scan, address or PIN. On failure it says what went wrong and offers Try
 * again (Pair when AuthDeck Agent gave no pairing code). When the agent refused the deck because
 * it was unpaired there, it never pairs by itself: it says so and offers Pair again. Every button
 * asks the person in AuthDeck Agent's native dialog first (askToPairAgain).
 */
import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { haptics } from '../../lib/haptics';
import type { DeckBridge } from '../../platform/deckBridge';
import { useStore } from '../../state/store';
import { useUi } from '../../state/ui';
import { GhostButton, PrimaryButton } from '../../ui/controls';
import { Text } from '../../ui/Text';
import { useColorway, useScreen } from '../../ui/theme';
import { Notice } from '../authflows/parts';
import { BrandMark } from '../pair/ComputerTile';
import type { DeckPairProblem } from './deckPairing';
import { DeckPairingFlow, type DeckPairingStage, failureButtonLabel } from './deckPairingFlow';

export const DECK_UNPAIRED_TITLE = 'This computer unpaired the deck.';
const DECK_UNPAIRED_DETAIL = 'The deck pairs again only when you ask. AuthDeck Agent asks you to confirm first.';

export function DeckPairing({ bridge }: { bridge: DeckBridge }) {
  const cw = useColorway();
  const screen = useScreen();
  const insets = useSafeAreaInsets();
  const canCancel = useStore((s) => s.computers.some((c) => c.agentId === s.activeId));
  const [flow, setFlow] = useState<DeckPairingFlow | null>(null);
  const [stage, setStage] = useState<DeckPairingStage>({ kind: 'pairing' });

  useEffect(() => {
    // Read once: whether this view opened because the agent refused the deck as unpaired.
    const wasUnpaired = useUi.getState().repairReason === 'unpaired';
    let shownKind: DeckPairingStage['kind'] | null = null;
    const next = new DeckPairingFlow(bridge, wasUnpaired, (shown) => {
      setStage(shown);
      // Once per failure: asking and cancelling the dialog show the same failure again.
      const newlyFailed = shown.kind === 'failed' && shownKind !== 'failed';
      shownKind = shown.kind;
      if (newlyFailed) haptics.error();
      if (shown.kind !== 'paired') return;
      haptics.success();
      useUi.getState().finishPairing();
    });
    setFlow(next);
    setStage(next.current);
    void next.start();
    return () => next.dispose();
  }, [bridge]);

  const large = !screen.compact;
  const failed = stage.kind === 'failed';
  const unpaired = stage.kind === 'unpaired';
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
          {failed ? "Couldn't pair with this computer" : unpaired ? DECK_UNPAIRED_TITLE : 'Pairing with this computer…'}
        </Text>
        {failed ? (
          <Notice tone="danger">{`${stage.problem.title} ${stage.problem.detail}`}</Notice>
        ) : unpaired ? (
          <Text variant={large ? 'lead' : 'body'} tone="dim">
            {DECK_UNPAIRED_DETAIL}
          </Text>
        ) : (
          <Text variant={large ? 'lead' : 'body'} tone="dim" accessibilityLiveRegion="polite">
            The deck is pairing with AuthDeck Agent on this computer. There's nothing to type.
          </Text>
        )}
        {failed || unpaired || canCancel ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            {failed ? <FailureButton problem={stage.problem} asking={stage.asking} onPress={() => void flow?.tryAgain()} /> : null}
            {unpaired ? <PrimaryButton label="Pair again" icon="link" disabled={stage.asking} onPress={() => void flow?.pairAgain()} /> : null}
            {canCancel ? <GhostButton label="Cancel" icon="close" onPress={() => useUi.getState().finishPairing()} /> : null}
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

function FailureButton({ problem, asking, onPress }: { problem: DeckPairProblem; asking: boolean; onPress: () => void }) {
  const label = failureButtonLabel(problem);
  return <PrimaryButton label={label} icon={label === 'Pair' ? 'link' : 'reload'} disabled={asking} onPress={onPress} />;
}

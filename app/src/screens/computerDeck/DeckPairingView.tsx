/**
 * The computer deck's pairing view: it pairs with the agent in AuthDeck Agent by itself, so there
 * is no scan, address or PIN to type. On failure it says what went wrong and offers Try again.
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
import { DeckPairError, type DeckPairProblem, pairWithThisComputer } from './deckPairing';

type Stage = { kind: 'pairing' } | { kind: 'failed'; problem: DeckPairProblem };

export function DeckPairing({ bridge }: { bridge: DeckBridge }) {
  const cw = useColorway();
  const screen = useScreen();
  const insets = useSafeAreaInsets();
  const canCancel = useStore((s) => s.computers.some((c) => c.agentId === s.activeId));
  const [stage, setStage] = useState<Stage>({ kind: 'pairing' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setStage({ kind: 'pairing' });
    pairWithThisComputer(bridge).then(
      () => {
        if (!current) return;
        haptics.success();
        useUi.getState().finishPairing();
      },
      (err: unknown) => {
        if (!current) return;
        haptics.error();
        if (!(err instanceof DeckPairError)) console.warn('deck pairing:', err instanceof Error ? err.message : String(err));
        setStage({ kind: 'failed', problem: err instanceof DeckPairError ? err.problem : { title: 'Pairing stopped unexpectedly.', detail: 'Try again.' } });
      },
    );
    return () => {
      current = false;
    };
  }, [bridge, attempt]);

  const large = !screen.compact;
  const failed = stage.kind === 'failed';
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
          {failed ? "Couldn't pair with this computer" : 'Pairing with this computer…'}
        </Text>
        {failed ? (
          <Notice tone="danger">{`${stage.problem.title} ${stage.problem.detail}`}</Notice>
        ) : (
          <Text variant={large ? 'lead' : 'body'} tone="dim" accessibilityLiveRegion="polite">
            The deck is pairing with AuthDeck Agent on this computer. There's nothing to type.
          </Text>
        )}
        {failed || canCancel ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            {failed ? <PrimaryButton label="Try again" icon="reload" onPress={() => setAttempt((n) => n + 1)} /> : null}
            {canCancel ? <GhostButton label="Cancel" icon="close" onPress={() => useUi.getState().finishPairing()} /> : null}
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

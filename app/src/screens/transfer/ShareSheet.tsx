/**
 * Files another app shared to AuthDeck: "Send to <computer>", listing them. Nothing is sent until
 * the person taps Send; Cancel drops them.
 */
import { View } from 'react-native';

import { haptics } from '../../lib/haptics';
import { useLive } from '../../state/live';
import { useActiveComputer } from '../../state/store';
import { transfers, useFileTransferOffered, useTransfers } from '../../transfer/app';
import { GhostButton, PrimaryButton } from '../../ui/controls';
import { Sheet } from '../../ui/Sheet';
import { Text } from '../../ui/Text';
import { Group, ROW_PAD } from '../settings/rows';
import { FileLine } from './parts';
import { sharedSummary } from './view';

const report = (err: unknown) => {
  haptics.error();
  useLive.getState().showToast({ tone: 'fail', title: "Couldn't send the files", detail: err instanceof Error ? err.message : String(err) });
};

export function ShareSheet() {
  const items = useTransfers((view) => view.shared);
  const computer = useActiveComputer();
  const offered = useFileTransferOffered();
  const online = useLive((s) => s.status === 'online');
  const canSend = computer !== null && offered && online;
  const why = !computer
    ? 'Pair a computer first, then share the files again.'
    : !offered
      ? `${computer.name} runs an AuthDeck Agent without file transfer. Update it, then share the files again.`
      : !online
        ? `${computer.name} isn't connected. AuthDeck keeps trying; Send works once it is.`
        : null;
  const cancel = () => transfers?.dismissShared();
  return (
    <Sheet
      visible={items.length > 0}
      onClose={cancel}
      title={computer ? `Send to ${computer.name}` : 'Send to your computer'}
      subtitle={sharedSummary(items.length, items.reduce((n, item) => n + item.size, 0))}
      maxWidth={600}
      footer={
        <View style={{ flexDirection: 'row', gap: 12 }}>
          <GhostButton grow label="Cancel" onPress={cancel} />
          <PrimaryButton
            grow
            label="Send"
            icon="upload"
            disabled={!canSend}
            onPress={() => {
              haptics.tick();
              transfers?.sendShared().catch(report);
            }}
          />
        </View>
      }
    >
      {why ? (
        <Text tone="dim" accessibilityLiveRegion="polite">
          {why}
        </Text>
      ) : null}
      <Group>
        {items.map((item) => (
          <View key={item.uri} style={{ paddingHorizontal: ROW_PAD, paddingVertical: 12 }}>
            <FileLine name={item.name} size={item.size} />
          </View>
        ))}
      </Group>
    </Sheet>
  );
}

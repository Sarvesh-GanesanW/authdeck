/** Every transfer this phone knows: progress, speed and time left, with Pause, Resume, Cancel, Try again and Open. */
import { Platform, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { haptics } from '../../lib/haptics';
import { useStore } from '../../state/store';
import { transfers, useTransfers } from '../../transfer/app';
import { isFinished, MAX_RUNNING_TRANSFERS, type TransferRow } from '../../transfer/controller';
import { openReceivedFile } from '../../transfer/open';
import { useLive } from '../../state/live';
import { GhostButton } from '../../ui/controls';
import type { GlyphName } from '../../ui/Icon';
import { Sheet } from '../../ui/Sheet';
import { Text } from '../../ui/Text';
import { Group, Section } from '../settings/rows';
import { OfferRow, SAVED_WHERE } from './IncomingSheet';
import { FileLine, ProgressTrack } from './parts';
import { ACTION_LABELS, type RowAction, rowView } from './view';

const ACTION_ICONS: Record<RowAction, GlyphName> = {
  pause: 'pause',
  resume: 'play',
  cancel: 'close',
  retry: 'reload',
  open: 'file',
  remove: 'trash',
};

const report = (title: string) => (err: unknown) => {
  haptics.error();
  useLive.getState().showToast({ tone: 'fail', title, detail: err instanceof Error ? err.message : String(err) });
};

function runAction(row: TransferRow, action: RowAction): void {
  const controller = transfers;
  if (!controller) return;
  haptics.tick();
  const id = row.transferId;
  const actions: Record<RowAction, () => Promise<void>> = {
    pause: () => controller.pause(id),
    resume: () => controller.resume(id),
    cancel: () => controller.cancel(id),
    retry: () => controller.retry(id),
    remove: () => controller.remove(id),
    open: () => openReceivedFile(row.savedUri!, row.savedName ?? row.name),
  };
  actions[action]().catch(report(action === 'open' ? `Couldn't open ${row.savedName ?? row.name}` : `Couldn't ${ACTION_LABELS[action].toLowerCase()} ${row.name}`));
}

export function TransfersSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const rows = useTransfers((view) => view.rows);
  const offers = useTransfers((view) => view.incoming);
  const queued = useTransfers((view) => view.queued);
  const queuedSends = useTransfers((view) => view.queuedSends);
  const waiting = queued.length + queuedSends.length;
  const names = useStore(useShallow((s) => Object.fromEntries(s.computers.map((c) => [c.agentId, c.name]))));
  const anyFinished = rows.some(isFinished);
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Transfers"
      subtitle="Files moving between this phone and your computers."
      maxWidth={640}
      tall
      footer={anyFinished ? <GhostButton label="Clear finished" icon="close" onPress={() => void transfers?.clearFinished().catch(report("Couldn't clear the list"))} /> : undefined}
    >
      {offers.length > 0 ? (
        <Section title="Waiting for you" footer={SAVED_WHERE}>
          <Group>
            {offers.map((offer) => (
              <OfferRow key={offer.offerId} offer={offer} />
            ))}
          </Group>
        </Section>
      ) : null}
      {waiting > 0 ? (
        <Section title="Waiting to start" footer={`${MAX_RUNNING_TRANSFERS} files move at a time; these start as others finish.`}>
          <Group>
            {queued.map((offer) => (
              <QueuedRow key={offer.offerId} name={offer.name} size={offer.size} onCancel={async () => transfers?.decline(offer.offerId)} />
            ))}
            {queuedSends.map((queuedSend) => (
              <QueuedRow key={queuedSend.sendId} name={queuedSend.file.name} size={queuedSend.file.size} onCancel={async () => transfers?.cancelQueuedSend(queuedSend.sendId)} />
            ))}
          </Group>
        </Section>
      ) : null}
      {rows.length === 0 && offers.length === 0 && waiting === 0 ? (
        <Text tone="dim">Nothing yet. Send files from your computer&apos;s sheet here, or drop files on the AuthDeck Agent window on your computer.</Text>
      ) : rows.length === 0 ? null : (
        <Group>
          {rows.map((row) => (
            <TransferRowView key={row.transferId} row={row} computerName={(row.agentId && names[row.agentId]) || 'Computer'} />
          ))}
        </Group>
      )}
    </Sheet>
  );
}

/** A saved offer or a send waiting for a free slot, with Cancel. */
function QueuedRow({ name, size, onCancel }: { name: string; size: number; onCancel: () => Promise<void> }) {
  const cancel = () => {
    haptics.tick();
    onCancel().catch(report(`Couldn't cancel ${name}`));
  };
  return (
    <View style={{ gap: 10, paddingHorizontal: 18, paddingVertical: 12 }}>
      <FileLine name={name} size={size} />
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10 }}>
        <GhostButton small icon={ACTION_ICONS.cancel} label={ACTION_LABELS.cancel} onPress={cancel} />
      </View>
    </View>
  );
}

function TransferRowView({ row, computerName }: { row: TransferRow; computerName: string }) {
  const view = rowView(row, computerName, Platform.OS);
  return (
    <View style={{ gap: 8, paddingHorizontal: 18, paddingVertical: 14 }}>
      <View style={{ gap: 2 }}>
        <Text weight="semibold" numberOfLines={1} ellipsizeMode="middle">
          {view.name}
        </Text>
        <Text variant="caption" tone="dim">
          {view.direction}
        </Text>
      </View>
      <ProgressTrack progress={view.progress} label={`${view.name}, ${view.status}`} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 2 }}>
        <Text variant="label" tone="dim" style={{ flexShrink: 1 }}>
          {view.status}
        </Text>
        {view.speed ? (
          <Text variant="label" tone="dim">
            {view.speed}
          </Text>
        ) : null}
        {view.timeLeft ? (
          <Text variant="label" tone="dim">
            {view.timeLeft}
          </Text>
        ) : null}
      </View>
      {view.note ? (
        <Text variant="caption" tone="dim">
          {view.note}
        </Text>
      ) : null}
      {view.problem ? (
        <Text variant="caption" tone="danger" accessibilityLiveRegion="polite">
          {view.problem}
        </Text>
      ) : null}
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 10 }}>
        {view.actions.map((action) => (
          <GhostButton key={action} small icon={ACTION_ICONS[action]} label={ACTION_LABELS[action]} onPress={() => runAction(row, action)} />
        ))}
      </View>
    </View>
  );
}

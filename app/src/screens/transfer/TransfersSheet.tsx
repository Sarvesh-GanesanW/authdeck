/**
 * Every transfer this phone knows, one row each: what it is, where it goes, how far it is and why it
 * waits, with Pause, Resume, Try again or Open in words and a cross that cancels or removes it.
 */
import { Platform, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { haptics } from '../../lib/haptics';
import { useStore } from '../../state/store';
import { transfers, useTransfers } from '../../transfer/app';
import { isFinished, MAX_RUNNING_TRANSFERS, type TransferRow } from '../../transfer/controller';
import { openReceivedFile } from '../../transfer/open';
import { useLive } from '../../state/live';
import { Art, Pictured } from '../../ui/art';
import { GhostButton, IconButton } from '../../ui/controls';
import type { GlyphName } from '../../ui/Icon';
import { Sheet } from '../../ui/Sheet';
import { Text } from '../../ui/Text';
import { useColorway } from '../../ui/theme';
import { Group, ROW_PAD, Section } from '../settings/rows';
import { OfferRow, SAVED_WHERE } from './IncomingSheet';
import { FileLine, FileName, ProgressTrack } from './parts';
import { ACTION_LABELS, type RowAction, rowView } from './view';

const ACTION_ICONS: Record<RowAction, GlyphName> = {
  pause: 'pause',
  resume: 'play',
  cancel: 'x',
  retry: 'rotate-cw',
  open: 'file',
  remove: 'x',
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
      footer={anyFinished ? <GhostButton label="Clear finished" onPress={() => void transfers?.clearFinished().catch(report("Couldn't clear the list"))} /> : undefined}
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
        <View style={{ paddingVertical: 12 }}>
          <Pictured art={<Art name="empty" size={176} />}>
            <Text variant="heading" style={{ textAlign: 'center' }}>
              Nothing sent or received yet
            </Text>
            <Text tone="dim" style={{ textAlign: 'center' }}>
              Send files from your computer&apos;s sheet here, or drop files on the AuthDeck Agent window on your computer.
            </Text>
          </Pictured>
        </View>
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
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: ROW_PAD, paddingRight: 4, paddingVertical: 6 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <FileLine name={name} size={size} />
      </View>
      <IconButton icon={ACTION_ICONS.cancel} onPress={cancel} label={`${ACTION_LABELS.cancel} ${name}`} />
    </View>
  );
}

/** Cancelling and removing are the cross at the end of the row; everything else says what it does. */
const inWords = (action: RowAction) => action !== 'cancel' && action !== 'remove';

function TransferRowView({ row, computerName }: { row: TransferRow; computerName: string }) {
  const cw = useColorway();
  const view = rowView(row, computerName, Platform.OS);
  const act = (action: RowAction) => () => runAction(row, action);
  return (
    <View style={{ gap: 8, paddingHorizontal: ROW_PAD, paddingVertical: 12 }}>
      <View style={{ gap: 1 }}>
        <FileName name={view.name} />
        <Text variant="caption" tone="dim">
          {view.size ? `${view.direction}, ${view.size}` : view.direction}
        </Text>
      </View>
      <ProgressTrack progress={view.progress} way={view.way} label={`${view.name}, ${view.status}`} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 1 }}>
          <Text variant="label" numberOfLines={2} color={view.way === 'done' ? cw.ok : undefined} style={{ flexShrink: 1 }}>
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
        {view.actions.filter(inWords).map((action) => (
          <GhostButton key={action} small icon={ACTION_ICONS[action]} label={ACTION_LABELS[action]} accessibilityLabel={`${ACTION_LABELS[action]} ${view.name}`} onPress={act(action)} />
        ))}
        {view.actions.filter((action) => !inWords(action)).map((action) => (
          // The cross ends where the row's text ends, its touch area reaches into the margin.
          <View key={action} style={{ marginRight: 4 - ROW_PAD }}>
            <IconButton icon={ACTION_ICONS[action]} onPress={act(action)} label={`${ACTION_LABELS[action]} ${view.name}`} />
          </View>
        ))}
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
    </View>
  );
}

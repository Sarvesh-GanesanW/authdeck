/**
 * Every transfer this phone knows, one row each: what it is, where it goes, how far it is and why it
 * waits, with Pause, Resume, Try again or Open in words and a cross that cancels or removes it. Above
 * them what waits for the person: offers, and files that did not get through, with the reason.
 */
import { memo, type ReactNode, useState } from 'react';
import { Platform, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { haptics } from '../../lib/haptics';
import { useActiveComputer, useStore } from '../../state/store';
import { transfers, useTransfers } from '../../transfer/app';
import type { IncomingOffer, QueuedSend, TransferRow, UnsentFile } from '../../transfer/controller';
import { openReceivedFile } from '../../transfer/open';
import { directionWords, sizeWords } from '../../transfer/words';
import { useLive } from '../../state/live';
import { Art, Pictured } from '../../ui/art';
import { GhostButton, IconButton } from '../../ui/controls';
import type { GlyphName } from '../../ui/Icon';
import { Sheet } from '../../ui/Sheet';
import { Text } from '../../ui/Text';
import { useColorway } from '../../ui/theme';
import { Group, ROW_PAD, Section } from '../settings/rows';
import { AnswerAll, OfferRow, SAVED_WHERE } from './IncomingSheet';
import { FileLine, FileName, MoreRow, ProgressTrack } from './parts';
import { ACTION_LABELS, firstOf, firstStopped, type RowAction, rowGroups, rowView, stoppedTitle, triesAgain, waitingWords } from './view';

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

/** A button's work, with what to say when it fails. */
function press(work: () => Promise<void> | undefined, title: string): void {
  haptics.tick();
  work()?.catch(report(title));
}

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

/** Rows drawn of the files that wait, and of the finished ones to begin with: a thousand rows would take seconds to draw. */
const WAITING_SHOWN = 20;
const FINISHED_SHOWN = 30;

export function TransfersSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const anyOver = useTransfers((view) => rowGroups(view.rows).over.length > 0);
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Transfers"
      subtitle="Files moving between this phone and your computers."
      maxWidth={640}
      tall
      footer={anyOver ? <GhostButton label="Clear finished" onPress={() => void transfers?.clearFinished().catch(report("Couldn't clear the list"))} /> : undefined}
    >
      <TransferList />
    </Sheet>
  );
}

/** Drawn only while the sheet is open, so the sheets that are closed don't follow every step of a transfer. */
function TransferList() {
  const { rows, incoming, queued, queuedSends, unsent } = useTransfers(
    useShallow((view) => ({ rows: view.rows, incoming: view.incoming, queued: view.queued, queuedSends: view.queuedSends, unsent: view.unsent })),
  );
  const names = useStore(useShallow((s) => Object.fromEntries(s.computers.map((c) => [c.agentId, c.name]))));
  const [overShown, setOverShown] = useState(FINISHED_SHOWN);
  const { underWay, stopped, over } = rowGroups(rows);
  const rowOf = (row: TransferRow) => <TransferRowView key={row.transferId} row={row} computerName={(row.agentId && names[row.agentId]) || 'Computer'} />;

  if (rows.length + incoming.length + queued.length + queuedSends.length + unsent.length === 0) return <NothingYet />;
  const finished = firstOf(over, overShown);
  const moving = firstOf(underWay, WAITING_SHOWN);
  return (
    <>
      {incoming.length > 0 ? <WaitingForYou offers={incoming} /> : null}
      {stopped.length + unsent.length > 0 ? (
        <Stopped rows={stopped} unsent={unsent} rowOf={rowOf} />
      ) : null}
      {underWay.length > 0 ? (
        <Group>
          {moving.first.map(rowOf)}
          {moving.more > 0 ? <MoreRow count={moving.more} /> : null}
        </Group>
      ) : null}
      {queued.length + queuedSends.length > 0 ? <WaitingToStart queued={queued} queuedSends={queuedSends} /> : null}
      {over.length > 0 ? (
        <Section title="Finished">
          <Group>{finished.first.map(rowOf)}</Group>
          {finished.more > 0 ? <GhostButton small label={`Show older ones (${finished.more})`} onPress={() => setOverShown(overShown + 2 * FINISHED_SHOWN)} /> : null}
        </Section>
      ) : null}
    </>
  );
}

function NothingYet() {
  return (
    <View style={{ paddingVertical: 12 }}>
      <Pictured art={<Art name="empty" size={188} />}>
        <Text variant="heading" style={{ textAlign: 'center' }}>
          Nothing sent or received yet
        </Text>
        <Text tone="dim" style={{ textAlign: 'center' }}>
          Send files from your computer&apos;s sheet here, or drop files on the AuthDeck Agent window on your computer.
        </Text>
      </Pictured>
    </View>
  );
}

/** Offers the person has not answered. */
function WaitingForYou({ offers }: { offers: readonly IncomingOffer[] }) {
  const { first, more } = firstOf(offers, WAITING_SHOWN);
  return (
    <Section title="Waiting for you" footer={SAVED_WHERE}>
      <Group>
        {first.map((offer) => (
          <OfferRow key={offer.offerId} offer={offer} />
        ))}
        {more > 0 ? <MoreRow count={more} /> : null}
      </Group>
      {offers.length > 1 ? <AnswerAll offers={offers} /> : null}
    </Section>
  );
}

/** What did not get through, each with its reason, and one button that tries all of it again. */
function Stopped({ rows, unsent, rowOf }: { rows: readonly TransferRow[]; unsent: readonly UnsentFile[]; rowOf: (row: TransferRow) => ReactNode }) {
  const shown = firstStopped(rows, unsent, WAITING_SHOWN);
  const again = triesAgain(rows, unsent);
  // A transfer that stopped has a button of its own.
  const needsButton = again > 1 || unsent.some((file) => file.canRetry);
  return (
    <Section title={stoppedTitle(rows, unsent)}>
      <Group>
        {shown.rows.map(rowOf)}
        {shown.unsent.map((file) => (
          <UnsentRow key={file.key} file={file} />
        ))}
        {shown.more > 0 ? <MoreRow count={shown.more} /> : null}
      </Group>
      {rows.length + unsent.length > 1 || needsButton ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
          {rows.length + unsent.length > 1 ? <GhostButton grow label="Remove all" onPress={() => press(() => transfers?.removeStopped(), "Couldn't remove them")} /> : null}
          {needsButton ? (
            <GhostButton grow icon={ACTION_ICONS.retry} label={again > 1 ? 'Try all again' : ACTION_LABELS.retry} onPress={() => press(() => transfers?.tryAllAgain(), "Couldn't try again")} />
          ) : null}
        </View>
      ) : null}
    </Section>
  );
}

/** A file that could not be sent or saved: which, where it was to go, and why it didn't. */
const UnsentRow = memo(function UnsentRow({ file }: { file: UnsentFile }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 4, paddingLeft: ROW_PAD, paddingRight: 4, paddingVertical: 8 }}>
      <View style={{ flex: 1, minWidth: 0, gap: 1, paddingTop: 4 }}>
        <FileName name={file.name} />
        <Text variant="caption" tone="dim">
          {`${directionWords(file.direction, file.computerName)}, ${sizeWords(file.size)}`}
        </Text>
        <Text variant="caption" tone="danger">
          {file.reason}
        </Text>
      </View>
      <IconButton icon={ACTION_ICONS.remove} onPress={() => press(() => transfers?.removeUnsent(file.key), `Couldn't remove ${file.name}`)} label={`${ACTION_LABELS.remove} ${file.name}`} />
    </View>
  );
});

/** Files that start by themselves, and why they wait. */
function WaitingToStart({ queued, queuedSends }: { queued: readonly IncomingOffer[]; queuedSends: readonly QueuedSend[] }) {
  const held = useTransfers((view) => view.held);
  const isOnline = useLive((s) => s.status === 'online');
  const computer = useActiveComputer();
  const waiting = [
    ...queued.map(({ offerId, agentId, computerName, name, size }) => ({ key: offerId, agentId, computerName, name, size, cancel: () => transfers?.decline(offerId) })),
    ...queuedSends.map(({ sendId, agentId, computerName, file }) => ({ key: sendId, agentId, computerName, name: file.name, size: file.size, cancel: async () => transfers?.cancelQueuedSend(sendId) })),
  ];
  const { first, more } = firstOf(waiting, WAITING_SHOWN);
  return (
    <Section title="Waiting to start" footer={waitingWords(waiting, isOnline ? computer : null, held)}>
      <Group>
        {first.map(({ key, name, size, cancel }) => (
          <View key={key} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: ROW_PAD, paddingRight: 4, paddingVertical: 6 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <FileLine name={name} size={size} />
            </View>
            <IconButton icon={ACTION_ICONS.cancel} onPress={() => press(cancel, `Couldn't cancel ${name}`)} label={`${ACTION_LABELS.cancel} ${name}`} />
          </View>
        ))}
        {more > 0 ? <MoreRow count={more} /> : null}
      </Group>
      {waiting.length > 1 ? <GhostButton small label="Cancel all that wait" onPress={() => press(() => transfers?.cancelWaiting(), "Couldn't cancel them")} /> : null}
    </Section>
  );
}

/** Cancelling and removing are the cross at the end of the row; everything else says what it does. */
const inWords = (action: RowAction) => action !== 'cancel' && action !== 'remove';

/** Drawn again only when its own transfer changed. */
const TransferRowView = memo(function TransferRowView({ row, computerName }: { row: TransferRow; computerName: string }) {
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
          <Text variant="label" color={view.way === 'done' ? cw.ok : undefined} style={{ flexShrink: 1 }}>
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
});

/**
 * The computer sheet's files part, for the computer in use: send photos, videos or any file to it,
 * open the transfer list, and choose whether its files are saved without asking. Drawn only where
 * file transfer runs and that computer's agent serves it.
 */
import { useState } from 'react';
import { View } from 'react-native';

import { haptics } from '../../lib/haptics';
import { useLive } from '../../state/live';
import { useActiveComputer } from '../../state/store';
import { transfers, useFileTransferOffered, useTransfers } from '../../transfer/app';
import { type PickedFiles, pickFiles, pickPhotosAndVideos } from '../../transfer/pickers';
import { GhostButton } from '../../ui/controls';
import { Group, Section, SwitchRow } from '../settings/rows';
import { TransfersSheet } from './TransfersSheet';
import { activeRows } from './view';

function tellUnreadable(unreadable: string[]): void {
  if (unreadable.length === 0) return;
  const what = unreadable.length === 1 ? unreadable[0]! : `${unreadable.length} of the files`;
  useLive.getState().showToast({ tone: 'fail', title: `AuthDeck couldn't read ${what}`, detail: 'Pick it again, or pick another copy. The rest are on their way.' });
}

async function pickAndSend(pick: () => Promise<PickedFiles>): Promise<void> {
  const picked = await pick();
  tellUnreadable(picked.unreadable);
  await transfers?.send(picked.files);
}

export function FilesSection() {
  const offered = useFileTransferOffered();
  const computer = useActiveComputer();
  const autoSave = useTransfers((view) => (computer ? view.autoSave.includes(computer.agentId) : false));
  const moving = useTransfers((view) => activeRows(view.rows).length);
  const [listOpen, setListOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  if (!offered || !computer) return null;

  const send = (pick: () => Promise<PickedFiles>) => {
    haptics.tick();
    setPicking(true);
    pickAndSend(pick)
      .catch((err: unknown) => {
        haptics.error();
        useLive.getState().showToast({ tone: 'fail', title: "Couldn't open the picker", detail: err instanceof Error ? err.message : String(err) });
      })
      .finally(() => setPicking(false));
  };

  return (
    <Section title={`Send files to ${computer.name}`} footer="Files go straight over your network. Large videos are fine.">
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
        <GhostButton grow label="Photos and videos" icon="image" disabled={picking} onPress={() => send(pickPhotosAndVideos)} />
        <GhostButton grow label="Files" icon="files" disabled={picking} onPress={() => send(pickFiles)} />
      </View>
      <GhostButton label={moving > 0 ? `Transfers (${moving} moving)` : 'Transfers'} icon="list-box" onPress={() => setListOpen(true)} />
      <Group>
        <SwitchRow
          label={`Save files from ${computer.name} without asking`}
          detail="Files it sends start saving at once."
          value={autoSave}
          onChange={(on) => void transfers?.setAutoSave(computer.agentId, on)}
        />
      </Group>
      <TransfersSheet visible={listOpen} onClose={() => setListOpen(false)} />
    </Section>
  );
}

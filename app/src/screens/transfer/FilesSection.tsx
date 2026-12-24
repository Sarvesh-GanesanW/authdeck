/**
 * The computer sheet's files part, for the computer in use: send photos, videos or any file to it,
 * open the transfer list, and choose whether its files are saved without asking. Drawn only where
 * file transfer runs and that computer's agent serves it.
 */
import { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { haptics } from '../../lib/haptics';
import { useActiveComputer } from '../../state/store';
import { picking, transfers, useFileTransferOffered, usePicking, useTransfers } from '../../transfer/app';
import { type PickedFiles, pickFiles, pickPhotosAndVideos } from '../../transfer/pickers';
import { GhostButton } from '../../ui/controls';
import { useWaited } from '../../ui/requestGuard';
import { Text } from '../../ui/Text';
import { useColorway } from '../../ui/theme';
import { Group, Section, SwitchRow } from '../settings/rows';
import { TransfersSheet } from './TransfersSheet';
import { transfersLabel } from './view';

function choose(pick: () => Promise<PickedFiles>): void {
  haptics.tick();
  void picking.choose(pick);
}

/** A picker that was closed without a choice says so within this time. */
const CHOICE_IS_HERE_MS = 250;

/** The phone copies what was chosen in its photo library before AuthDeck gets it. With many or long ones that takes a while. */
function GettingReady() {
  const cw = useColorway();
  const state = usePicking();
  const isCopying = state === 'getting-ready' || state === 'stopping';
  const hasWaited = useWaited(isCopying, CHOICE_IS_HERE_MS);
  if (!isCopying || !hasWaited) return null;
  return (
    <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <ActivityIndicator color={cw.textDim} />
      <Text variant="label" tone="dim" style={{ flex: 1 }}>
        {state === 'stopping' ? 'Stopping. Nothing is sent.' : 'Getting your files ready to send'}
      </Text>
      {state === 'getting-ready' ? (
        <GhostButton
          small
          label="Cancel"
          onPress={() => {
            haptics.tick();
            picking.stop();
          }}
        />
      ) : null}
    </View>
  );
}

export function FilesSection() {
  const offered = useFileTransferOffered();
  const computer = useActiveComputer();
  const autoSave = useTransfers((view) => (computer ? view.autoSave.includes(computer.agentId) : false));
  const listLabel = useTransfers(transfersLabel);
  const isPicking = usePicking() !== 'idle';
  const [listOpen, setListOpen] = useState(false);
  if (!offered || !computer) return null;

  return (
    <Section title={`Send files to ${computer.name}`} footer="Files go straight over your network. Large videos are fine.">
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
        <GhostButton grow label="Photos and videos" icon="image" disabled={isPicking} onPress={() => choose(pickPhotosAndVideos)} />
        <GhostButton grow label="Files" icon="files" disabled={isPicking} onPress={() => choose(pickFiles)} />
      </View>
      <GettingReady />
      <GhostButton label={listLabel} icon="list" onPress={() => setListOpen(true)} />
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

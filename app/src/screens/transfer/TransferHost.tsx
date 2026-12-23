/**
 * Runs file transfer for the app (transfer/app.ts) and draws the sheets that can open over any
 * screen: a computer's incoming files, files another app shared, and the list the header's
 * indicator opens. Draws nothing where transfers don't run.
 */
import { useEffect } from 'react';

import { startTransfers, transfersRunHere } from '../../transfer/app';
import { IncomingSheet } from './IncomingSheet';
import { useTransferUi } from './parts';
import { ShareSheet } from './ShareSheet';
import { TransfersSheet } from './TransfersSheet';

export function TransferHost() {
  useEffect(() => startTransfers(), []);
  const listOpen = useTransferUi((s) => s.listOpen);
  if (!transfersRunHere) return null;
  return (
    <>
      <TransfersSheet visible={listOpen} onClose={() => useTransferUi.getState().closeList()} />
      <ShareSheet />
      <IncomingSheet />
    </>
  );
}

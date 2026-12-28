/**
 * How the screens follow files on their way. The phone says four times a second how far each one is.
 * The words follow once a second, so they can be read, and at once when something happens: a file waits,
 * it stopped, it is there. The lines run on evenly in between (ProgressLine in parts.tsx).
 */
import { useEffect, useRef, useState } from 'react';
import { shallow } from 'zustand/shallow';

import { transferStore } from '../../transfer/app';
import type { TransferRow, TransferView } from '../../transfer/controller';

const CALM_MS = 1000;

/**
 * What `pick` finds in the transfers, at most once a second while it only `movesOn`. `pick` stays the same
 * for as long as the component lives.
 */
export function useCalmly<T extends object | null | undefined>(pick: (view: TransferView) => T, movesOn: (shown: T, now: T) => boolean): T {
  const [shown, setShown] = useState(() => pick(transferStore.getState()));
  const last = useRef(shown);
  useEffect(() => {
    let at = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      clearTimeout(timer);
      timer = undefined;
      at = Date.now();
      last.current = pick(transferStore.getState());
      setShown(last.current);
    };
    const look = () => {
      const now = pick(transferStore.getState());
      if (shallow(now, last.current)) return;
      if (!movesOn(last.current, now)) show();
      else timer ??= setTimeout(show, Math.max(0, at + CALM_MS - Date.now()));
    };
    // Something may have happened between the drawing and this.
    look();
    const stop = transferStore.subscribe(look);
    return () => {
      stop();
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return shown;
}

/** The two are the same but for how far the file is and how fast it goes. */
const onlyFurther = (shown: TransferRow | undefined, now: TransferRow | undefined) =>
  shown !== undefined && now !== undefined && shallow({ ...shown, bytesDone: 0, bytesPerSecond: 0, size: 0 }, { ...now, bytesDone: 0, bytesPerSecond: 0, size: 0 });

/** One transfer for its row in the list; undefined once it is removed. */
export function useTransferRow(transferId: string): TransferRow | undefined {
  return useCalmly((view) => view.rows.find((row) => row.transferId === transferId), onlyFurther);
}

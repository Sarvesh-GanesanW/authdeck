/**
 * What the deck's pairing view does, kept apart from React so it can be tested. On first use it
 * pairs at once (the person just chose Open Deck). After this computer unpaired the deck it waits:
 * only Pair again, confirmed in AuthDeck Agent's native dialog, starts a pairing. After a failure
 * the page can't know whether a ticket is still armed, so its button asks in that dialog too.
 */
import type { DeckBridge } from '../../platform/deckBridge';
import { DeckPairError, type DeckPairProblem, type DeckPairSteps, PAIRING_NOT_ASKED, pairWithThisComputer } from './deckPairing';

export type DeckPairingStage =
  | { kind: 'pairing' }
  /** This computer unpaired the deck; `asking` while AuthDeck Agent's dialog is up. */
  | { kind: 'unpaired'; asking: boolean }
  /** `asking` while AuthDeck Agent's dialog is up. */
  | { kind: 'failed'; problem: DeckPairProblem; asking: boolean }
  | { kind: 'paired'; name: string };

const PAIRING_STOPPED: DeckPairProblem = { title: 'Pairing stopped unexpectedly.', detail: 'Try again.' };
const ASK_FAILED: DeckPairProblem = {
  title: "AuthDeck Agent couldn't ask to pair the deck.",
  detail: 'Use "Open a deck here" in the AuthDeck Agent window, or try again.',
};

/** The failure's button: Pair when AuthDeck Agent gave no ticket for want of a go-ahead, Try again otherwise. */
export function failureButtonLabel(problem: DeckPairProblem): 'Pair' | 'Try again' {
  return problem === PAIRING_NOT_ASKED ? 'Pair' : 'Try again';
}

export class DeckPairingFlow {
  private disposed = false;
  private stage: DeckPairingStage;

  constructor(
    private readonly bridge: DeckBridge,
    /** True when the agent refused the deck because it was unpaired there. */
    private readonly wasUnpaired: boolean,
    private readonly onStage: (stage: DeckPairingStage) => void,
    private readonly steps?: DeckPairSteps,
  ) {
    this.stage = wasUnpaired ? { kind: 'unpaired', asking: false } : { kind: 'pairing' };
  }

  get current(): DeckPairingStage {
    return this.stage;
  }

  /** Pairs at once on first use; after an unpairing, waits for pairAgain. */
  start(): Promise<void> {
    return this.wasUnpaired ? Promise.resolve() : this.pair();
  }

  /** Pair again on the unpaired view: asks in AuthDeck Agent's dialog; pairs only when they confirm. */
  pairAgain(): Promise<void> {
    return this.askThenPair({ kind: 'unpaired', asking: false });
  }

  /**
   * The failure's button (Pair or Try again). A ticket is single use and the page can't tell
   * whether one is still armed, so this asks in the dialog first; on Cancel the failure stays.
   */
  tryAgain(): Promise<void> {
    const stage = this.stage;
    if (stage.kind !== 'failed') return Promise.resolve();
    return this.askThenPair({ kind: 'failed', problem: stage.problem, asking: false });
  }

  dispose(): void {
    this.disposed = true;
  }

  /** Shows `cancelled` with `asking` set while the dialog is up, and again if the person cancels. */
  private async askThenPair(cancelled: Extract<DeckPairingStage, { asking: boolean }>): Promise<void> {
    this.show({ ...cancelled, asking: true });
    let confirmed: boolean;
    try {
      confirmed = await this.bridge.agent.askToPairAgain();
    } catch (err) {
      console.warn('deck pair again:', err instanceof Error ? err.message : String(err));
      return this.show({ kind: 'failed', problem: ASK_FAILED, asking: false });
    }
    if (!confirmed) return this.show(cancelled);
    await this.pair();
  }

  private async pair(): Promise<void> {
    this.show({ kind: 'pairing' });
    try {
      const name = await pairWithThisComputer(this.bridge, this.steps);
      this.show({ kind: 'paired', name });
    } catch (err) {
      if (!(err instanceof DeckPairError)) console.warn('deck pairing:', err instanceof Error ? err.message : String(err));
      this.show({ kind: 'failed', problem: err instanceof DeckPairError ? err.problem : PAIRING_STOPPED, asking: false });
    }
  }

  private show(stage: DeckPairingStage): void {
    if (this.disposed) return;
    this.stage = stage;
    this.onStage(stage);
  }
}

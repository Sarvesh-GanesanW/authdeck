/**
 * What the deck's pairing view does, kept apart from React so it can be tested. On first use it
 * pairs at once (the person just chose Open Deck). After this computer unpaired the deck it waits:
 * only Pair again, confirmed in AuthDeck Agent's native dialog, starts a pairing.
 */
import type { DeckBridge } from '../../platform/deckBridge';
import { DeckPairError, type DeckPairProblem, type DeckPairSteps, pairWithThisComputer } from './deckPairing';

export type DeckPairingStage =
  | { kind: 'pairing' }
  /** This computer unpaired the deck; `asking` while AuthDeck Agent's dialog is up. */
  | { kind: 'unpaired'; asking: boolean }
  | { kind: 'failed'; problem: DeckPairProblem }
  | { kind: 'paired'; name: string };

const PAIRING_STOPPED: DeckPairProblem = { title: 'Pairing stopped unexpectedly.', detail: 'Try again.' };
const ASK_FAILED: DeckPairProblem = {
  title: "AuthDeck Agent couldn't ask to pair the deck again.",
  detail: "Choose Open Deck in AuthDeck Agent's menu, then try again.",
};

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

  /** Asks the person in AuthDeck Agent's dialog; pairs only when they confirm. */
  async pairAgain(): Promise<void> {
    this.show({ kind: 'unpaired', asking: true });
    let confirmed: boolean;
    try {
      confirmed = await this.bridge.agent.askToPairAgain();
    } catch (err) {
      console.warn('deck pair again:', err instanceof Error ? err.message : String(err));
      return this.show({ kind: 'failed', problem: ASK_FAILED });
    }
    if (!confirmed) return this.show({ kind: 'unpaired', asking: false });
    await this.pair();
  }

  /** After a failure: a ticket is single use, so after an unpairing this asks again too. */
  tryAgain(): Promise<void> {
    return this.wasUnpaired ? this.pairAgain() : this.pair();
  }

  dispose(): void {
    this.disposed = true;
  }

  private async pair(): Promise<void> {
    this.show({ kind: 'pairing' });
    try {
      const name = await pairWithThisComputer(this.bridge, this.steps);
      this.show({ kind: 'paired', name });
    } catch (err) {
      if (!(err instanceof DeckPairError)) console.warn('deck pairing:', err instanceof Error ? err.message : String(err));
      this.show({ kind: 'failed', problem: err instanceof DeckPairError ? err.problem : PAIRING_STOPPED });
    }
  }

  private show(stage: DeckPairingStage): void {
    if (this.disposed) return;
    this.stage = stage;
    this.onStage(stage);
  }
}

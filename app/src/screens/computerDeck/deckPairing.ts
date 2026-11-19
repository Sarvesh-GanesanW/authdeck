/**
 * The computer deck pairs with the agent in its own app, with nothing to type: the main process
 * hands over the pairing ticket (the QR code's link and the PIN) over IPC. The link proves the
 * agent's key, so it goes first; the PIN only when the link failed for a reason other than a
 * refusal. Pairing closes on the agent's side once the ticket is used, either way.
 *
 * The main process hands a ticket over only when a person asked to pair (Open Deck, "Use this
 * computer as a deck", or a confirmed askToPairAgain), so a deck that was unpaired never pairs
 * again by itself. Each pairing uses a link key made for it, so a key copied before an unpairing
 * is dead afterwards.
 */
import { RequestError } from '../../net/client';
import { parsePairLink } from '../../net/discovery';
import { renewDeviceLinkKey } from '../../net/linkIdentity';
import { type DeckBridge, type DeckBridgeErrorCode, deckBridgeErrorCode } from '../../platform/deckBridge';
import { KeyChangedError, type PairResult, describePairError, pairByLink, pairByPin, savePairing, targetFromLink } from '../pair/pairing';

export interface DeckPairProblem {
  title: string;
  detail: string;
}

export const PAIRING_BUSY: DeckPairProblem = {
  title: "AuthDeck Agent is pairing another device right now.",
  detail: 'Finish or close pairing in the AuthDeck Agent window, then try again.',
};
export const AGENT_NOT_RUNNING: DeckPairProblem = {
  title: "AuthDeck Agent's agent isn't running yet.",
  detail: 'Wait a moment, then try again. If it keeps happening, quit AuthDeck Agent and open it again.',
};
/** No one asked AuthDeck Agent to pair a deck, so it gave no ticket. */
export const PAIRING_NOT_ASKED: DeckPairProblem = {
  title: "AuthDeck Agent didn't hand the deck a pairing code, because no one asked it to pair.",
  detail: "Choose Open Deck in AuthDeck Agent's menu, or Use this computer as a deck in the AuthDeck Agent window, then try again.",
};
const AGENT_UNREACHABLE: DeckPairProblem = {
  title: "The deck couldn't reach the agent in AuthDeck Agent.",
  detail: 'Wait a moment, then try again. If it keeps happening, quit AuthDeck Agent and open it again.',
};
const AGENT_REFUSED: DeckPairProblem = {
  title: "AuthDeck Agent didn't accept the deck's pairing.",
  detail: 'Try again. If it keeps happening, quit AuthDeck Agent and open it again.',
};
const BAD_TICKET: DeckPairProblem = {
  title: "AuthDeck Agent gave the deck a pairing code it couldn't read.",
  detail: 'Close the deck and open it again from AuthDeck Agent, then try again.',
};

/** Thrown with the words to show; the cause stays for the log. */
export class DeckPairError extends Error {
  constructor(
    readonly problem: DeckPairProblem,
    options?: { cause?: unknown },
  ) {
    super(problem.title, options);
    this.name = 'DeckPairError';
  }
}

/** A refusal the agent said inside the link: the PIN would be refused too, so it isn't tried. */
function isRefusal(err: unknown): boolean {
  return err instanceof RequestError && err.fromComputer;
}

export interface DeckPairSteps {
  byLink: typeof pairByLink;
  byPin: typeof pairByPin;
  save: typeof savePairing;
  /** Makes and keeps a new link key for the deck before it pairs. */
  renewKey: () => Promise<void>;
}

const REAL_STEPS: DeckPairSteps = { byLink: pairByLink, byPin: pairByPin, save: savePairing, renewKey: renewDeviceLinkKey };

const TICKET_PROBLEMS: Partial<Record<DeckBridgeErrorCode, DeckPairProblem>> = {
  'pairing-busy': PAIRING_BUSY,
  'agent-not-running': AGENT_NOT_RUNNING,
  'not-armed': PAIRING_NOT_ASKED,
};

/** Pairs with the agent in this app and makes it the computer in use; returns its name. */
export async function pairWithThisComputer(bridge: DeckBridge, steps: DeckPairSteps = REAL_STEPS): Promise<string> {
  let ticket;
  try {
    ticket = await bridge.agent.pairingTicket();
  } catch (err) {
    const code = deckBridgeErrorCode(err);
    throw new DeckPairError((code && TICKET_PROBLEMS[code]) ?? BAD_TICKET, { cause: err });
  }
  try {
    // The ticket crosses IPC: a malformed one is the agent's fault, said plainly, not as a JS error.
    const link = typeof ticket?.pairUrl === 'string' ? parsePairLink(ticket.pairUrl) : null;
    if (!link) throw new DeckPairError(BAD_TICKET);
    await steps.renewKey();
    let result: PairResult;
    try {
      result = await steps.byLink(link);
    } catch (err) {
      if (isRefusal(err)) throw err;
      result = await steps.byPin(targetFromLink(link), ticket.pin);
    }
    return saveOwnAgent(result, steps.save);
  } catch (err) {
    if (err instanceof DeckPairError) throw err;
    // The agent is in this app: Wi-Fi and firewall advice for a phone doesn't apply.
    if (err instanceof RequestError && (err.code === 'offline' || err.code === 'timeout')) throw new DeckPairError(AGENT_UNREACHABLE, { cause: err });
    // A refusal's own words are written for a phone (scan the QR code, type the PIN).
    if (isRefusal(err)) throw new DeckPairError(AGENT_REFUSED, { cause: err });
    const target = { name: 'AuthDeck Agent', platform: null, hosts: ['127.0.0.1'], port: 0, agentId: null, startedFrom: 'qr' as const };
    const words = describePairError(err, target);
    throw new DeckPairError({ title: words.title, detail: words.detail ?? 'Try again.' }, { cause: err });
  } finally {
    await bridge.agent.pairingDone().catch(() => undefined);
  }
}

/**
 * Saves the pairing as the computer in use. The ticket came over IPC from this app's own main
 * process and the link proved the agent's key, so a conflict with a saved entry (AuthDeck Agent
 * reset here, so a new key under the same id) is this computer's own: it is saved without asking.
 */
function saveOwnAgent(result: PairResult, save: typeof savePairing): string {
  try {
    return save(result, { activate: true });
  } catch (err) {
    if (!(err instanceof KeyChangedError)) throw err;
    return save(result, { activate: true, confirmed: err.conflict });
  }
}

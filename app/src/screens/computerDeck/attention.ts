/**
 * What the computer deck asks of its window when a request arrives while it may be hidden: come
 * forward, and post a notification that opens it. Titles and bodies name the set and the
 * computer, never a value. Pure.
 */
import type { EnvJoinRequestView, EnvRequestView } from '../../auth/envContract';
import type { DeckAttention } from '../../platform/deckBridge';

export function envRequestAttention(request: EnvRequestView): DeckAttention {
  switch (request.kind) {
    case 'run':
    case 'pull':
      return { reason: 'env-release', title: `${request.computerName} asks for ${request.setName}`, body: `${request.command}. Allow or deny it in the deck.` };
    case 'push':
      return { reason: 'env-change', title: `${request.computerName} wants to change ${request.setName}`, body: 'Review and sign the change in the deck.' };
    case 'create':
      return { reason: 'env-change', title: `${request.computerName} wants to make ${request.setName}`, body: 'Approve or deny the new env set in the deck.' };
    case 'join-keys':
      return { reason: 'env-join', title: `Join ${request.setName}?`, body: `${request.computerName} asks this deck to join a teammate's env set.` };
  }
}

export function envJoinAttention(request: EnvJoinRequestView): DeckAttention {
  return { reason: 'env-join', title: `A device asks to join ${request.setName}`, body: 'Compare the check code in the deck, then approve or deny.' };
}

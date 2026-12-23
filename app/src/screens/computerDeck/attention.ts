/**
 * What the computer deck asks of its window when a request arrives while it may be hidden: come
 * forward, and post a notification that opens it. The title names the set and the computer, never
 * a value or the command line (which may carry secrets or private paths). No body is sent: the
 * main process writes the notification's text for each reason. Pure.
 */
import type { EnvJoinRequestView, EnvRequestView } from '../../auth/envContract';
import type { DeckAttention } from '../../platform/deckBridge';

export function envRequestAttention(request: EnvRequestView): DeckAttention {
  switch (request.kind) {
    case 'run':
    case 'pull':
      return { reason: 'env-release', title: `${request.computerName} asks for ${request.setName}` };
    case 'push':
      return { reason: 'env-change', title: `${request.computerName} wants to change ${request.setName}` };
    case 'create':
      return { reason: 'env-change', title: `${request.computerName} wants to make ${request.setName}` };
    case 'join-keys':
      return { reason: 'env-join', title: `Join ${request.setName}?` };
  }
}

export function envJoinAttention(request: EnvJoinRequestView): DeckAttention {
  return { reason: 'env-join', title: `A device asks to join ${request.setName}` };
}

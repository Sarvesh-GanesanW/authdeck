/**
 * What the pairing screens say about AuthDeck Agent when it isn't there: where to get it, and what
 * to do when a computer can't be reached. Each sentence claims only what the connection showed
 * (Reach in net/client.ts, NoAgent in net/discovery.ts).
 */
import { Platform } from 'react-native';

import type { RequestError } from '../../net/client';
import type { NoAgent } from '../../net/discovery';
import { device } from '../../platform/device';
import type { PairTarget } from './pairing';

export const GET_AGENT = 'Not installed yet? On the computer, go to authdeck.in/apps.';

/** With a device already paired, AuthDeck Agent opens on its list of devices; the code is behind this button. */
export const NO_CODE = 'No code or PIN there? Click “Pair another device”.';

/** Said before a computer is forgotten: Unpair is the button beside each device in that window. */
export function stopTrustingWords(name: string): string {
  return `To stop ${name} trusting this device as well, open AuthDeck Agent on it and click Unpair beside this device.`;
}

/**
 * The way round a router that keeps its devices apart. The computer gets a new address on the
 * hotspot, and a phone that is the hotspot can't search it, so the QR code is the way in; a browser
 * can't scan one.
 */
function hotspotWords(): string {
  const connect = device.identity.deviceForm() === 'phone' ? "Connect the computer to this phone's hotspot" : "Connect both devices to a phone's hotspot";
  return `Some routers keep devices apart. ${connect}, then ${Platform.OS === 'web' ? 'type the new address' : 'scan the QR code'} AuthDeck Agent shows.`;
}

/**
 * The iPhone and iPad setting that keeps an app off the network. The connection gives no reason when
 * it is off, so it is named whenever nothing came back.
 */
function localNetworkWords(): string {
  return Platform.OS === 'ios' ? " In this device's Settings, AuthDeck must be on under Privacy & Security, Local Network." : '';
}

/** What can block a computer that is on, has the program open and is in the same Wi-Fi. */
function blockedWords(platform: PairTarget['platform']): string {
  const firewall =
    platform === 'windows'
      ? ' Also allow AuthDeck Agent in the Windows firewall.'
      : platform === null
        ? ' On a Windows computer, also allow AuthDeck Agent in the firewall.'
        : '';
  return firewall + localNetworkWords();
}

/** A computer that could not be paired because the connection failed. */
export function unreachedWords(e: RequestError, target: Pick<PairTarget, 'name' | 'platform'>): { title: string; detail: string } {
  const title = `Could not reach ${target.name}.`;
  switch (e.reach) {
    case 'refused':
      return { title, detail: "The computer seems to be on, but AuthDeck Agent isn't open on it. Open it there, then try again." };
    case 'broke':
      return {
        title: `The connection to ${target.name} broke off.`,
        detail: 'Try again. If it keeps happening, quit AuthDeck Agent on the computer and open it again.',
      };
    case 'held':
      return { title: e.message, detail: e.hint ?? 'Try again.' };
    case 'silent':
    case 'unknown':
      return {
        title,
        detail: `Check that AuthDeck Agent is open on it and that both devices are on the same Wi-Fi.${blockedWords(target.platform)}\n\nStill nothing? ${hotspotWords()}`,
      };
  }
}

/** A typed address where no AuthDeck Agent was found. */
export function noAgentWords(why: NoAgent, address: string): { title: string; detail: string } {
  switch (why) {
    case 'refused':
      return { title: `AuthDeck Agent doesn't seem to be open at ${address}.`, detail: 'A computer seems to be on there. Open AuthDeck Agent on it, or check the address.' };
    case 'mute':
      return {
        title: `AuthDeck Agent didn't answer at ${address}.`,
        detail: 'Try again. If it keeps happening, check the address, or quit AuthDeck Agent on the computer and open it again.',
      };
    case 'other':
      return { title: `AuthDeck Agent wasn't found at ${address}.`, detail: 'Something else answered there. Check the address.' };
    case 'silent':
      return {
        title: `Nothing answered at ${address}.`,
        detail: `Check the address, that AuthDeck Agent is open there and that both devices are on the same Wi-Fi.${blockedWords(null)}\n\nStill nothing? ${hotspotWords()}`,
      };
  }
}

/** Under the list of computers; `nothingFound` once a search ended with an empty list. */
export function notListedWords(nothingFound: boolean): string {
  if (nothingFound) return `Still nothing?${localNetworkWords()} ${hotspotWords()}`;
  return 'Not listed? Check that AuthDeck Agent is open on the computer and that both devices are on the same Wi-Fi, or enter its address.';
}

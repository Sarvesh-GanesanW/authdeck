/**
 * The computer deck's passcode sheet: enter it to unlock, or set or change it. The main process
 * checks it (scrypt) and pauses after wrong tries; the pause is said here in plain words and the
 * button waits it out. Only on a computer without Touch ID is it asked for on unlock.
 */
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { haptics } from '../../lib/haptics';
import { lockFailureWords } from '../../platform/computerDeck';
import { type DeckBridge, deckBridgeErrorCode } from '../../platform/deckBridge';
import { noteDeckStorageFailure } from '../../platform/deckStorageDamaged';
import { GhostButton, PrimaryButton, Field } from '../../ui/controls';
import { Sheet } from '../../ui/Sheet';
import { Text } from '../../ui/Text';
import { Notice, TimeLeft, useOver } from '../authflows/parts';
import { deckPasscode, newPasscodeProblem, type PasscodeRequest, usePasscodeSheet } from './passcode';
import { deckLockErrorMessage } from './setupGate';

const TITLES = { enter: 'Enter the deck passcode', set: 'Set a deck passcode', change: 'Change the deck passcode' } as const;
const SAVE_FAILED = "The passcode wasn't saved. Close the deck and open it again from AuthDeck Agent, then try again.";
const UNLOCK_FAILED = "AuthDeck couldn't check the passcode on this computer. Close the deck and open it again from AuthDeck Agent, then try again.";

export function PasscodeSheet({ bridge }: { bridge: DeckBridge }) {
  const request = usePasscodeSheet((s) => s.request);
  // Keeps the last request drawn while the sheet slides away.
  const [shown, setShown] = useState<PasscodeRequest | null>(request);
  if (request && request !== shown) setShown(request);
  if (!shown) return null;
  return <PasscodeForm key={keyOf(shown)} bridge={bridge} request={shown} visible={request === shown} />;
}

const keys = new WeakMap<PasscodeRequest, number>();
let nextKey = 0;
function keyOf(request: PasscodeRequest): number {
  if (!keys.has(request)) keys.set(request, ++nextKey);
  return keys.get(request)!;
}

function PasscodeForm({ bridge, request, visible }: { bridge: DeckBridge; request: PasscodeRequest; visible: boolean }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blockedUntil, setBlockedUntil] = useState<number | null>(null);
  const [wrongTries, setWrongTries] = useState(0);
  const blocked = !useOver(blockedUntil);
  const asksCurrent = request.mode !== 'set';

  // A pause from earlier wrong tries outlives a restart: say so before anything is typed.
  useEffect(() => {
    if (!asksCurrent) return;
    bridge.lock
      .state()
      .then((state) => setBlockedUntil(state.passcodeBlockedUntil))
      .catch((err) => {
        noteDeckStorageFailure(err);
      });
  }, [bridge, asksCurrent]);

  const close = (done: boolean) => {
    if (busy) return;
    deckPasscode.finish(request, done);
  };

  const failed = (words: string, until?: number) => {
    haptics.error();
    setError(words);
    if (until !== undefined) setBlockedUntil(until);
    setCurrent('');
    setWrongTries((n) => n + 1);
  };

  const submit = async () => {
    setError(null);
    if (request.mode !== 'enter') {
      const problem = newPasscodeProblem(next, again);
      if (problem) {
        setError(problem);
        return;
      }
    }
    setBusy(true);
    try {
      if (request.mode === 'enter') {
        const why = await request.check(current);
        if (why) {
          const state = await bridge.lock.state().catch((err) => {
            noteDeckStorageFailure(err);
            return null;
          });
          failed(why, state?.passcodeBlockedUntil ?? undefined);
          return;
        }
      } else {
        const result = await bridge.lock.setPasscode({ current: request.mode === 'change' ? current : null, next });
        if (!result.ok) {
          failed(lockFailureWords(result, Date.now()), result.blockedUntil);
          return;
        }
      }
      haptics.success();
      deckPasscode.finish(request, true);
    } catch (e) {
      failed(passcodeSubmitError(request.mode, e));
    } finally {
      setBusy(false);
    }
  };

  const ready = !blocked && (request.mode === 'set' || current.length > 0) && (request.mode === 'enter' || (next.length > 0 && again.length > 0));
  const label = request.mode === 'enter' ? 'Unlock' : 'Save passcode';
  const footer = (
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <GhostButton grow label="Cancel" onPress={() => close(false)} />
      <PrimaryButton grow label={label} busy={busy} disabled={!ready} onPress={() => void submit()} />
    </View>
  );

  return (
    <Sheet visible={visible} onClose={() => close(false)} title={TITLES[request.mode]} maxWidth={520} footer={footer}>
      <Text tone="dim">{lead(request)}</Text>
      {asksCurrent ? (
        <Field
          label={request.mode === 'enter' ? 'Passcode' : 'Current passcode'}
          value={current}
          onChangeText={setCurrent}
          secureTextEntry
          autoFocus
          focusAgain={wrongTries}
          autoCapitalize="none"
          // Stays in the field: a browser would take the writing away after Return, a wrong try and all.
          blurOnSubmit={false}
          onSubmitEditing={() => (ready ? void submit() : undefined)}
        />
      ) : null}
      {request.mode !== 'enter' ? (
        <>
          <Field label="New passcode" value={next} onChangeText={setNext} secureTextEntry autoFocus={!asksCurrent} autoCapitalize="none" />
          <Field
            label="Type it again"
            value={again}
            onChangeText={setAgain}
            secureTextEntry
            autoCapitalize="none"
            // Stays in the field: a browser would take the writing away after Return, a wrong try and all.
            blurOnSubmit={false}
            onSubmitEditing={() => (ready ? void submit() : undefined)}
          />
        </>
      ) : null}
      {blocked ? (
        <Notice tone="warn" icon="hourglass">
          <Text variant="label">
            Too many wrong passcodes. Try again in <TimeLeft at={blockedUntil} words={waitWords} />.
          </Text>
        </Notice>
      ) : error ? (
        <Notice tone="danger">{error}</Notice>
      ) : null}
    </Sheet>
  );
}

function lead(request: PasscodeRequest): string {
  if (request.mode === 'enter') return `${request.reason}. Type the passcode you set for this deck.`;
  const rule = 'Use 6 or more characters. Only a salted hash of it stays on this computer, and after 5 wrong tries the deck pauses before taking another.';
  return request.mode === 'set' ? `App lock on this computer asks for this passcode. ${rule}` : `Type the current passcode, then the new one. ${rule}`;
}

function waitWords(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

function passcodeSubmitError(mode: PasscodeRequest['mode'], err: unknown): string {
  if (mode !== 'enter') return deckLockErrorMessage(err, SAVE_FAILED);
  if (deckBridgeErrorCode(err) !== null) return deckLockErrorMessage(err, UNLOCK_FAILED);
  const raw = err instanceof Error ? err.message : '';
  return raw && !raw.startsWith('Error invoking remote method') ? raw : UNLOCK_FAILED;
}

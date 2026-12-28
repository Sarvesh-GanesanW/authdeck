/** One account up close: its live code, typing it on the computer, renaming and deleting. */
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import type { AccountView } from '../../auth/contract';
import { useVaultPart, vaultActions, vaultNow } from '../../auth/useVault';
import { useSecond } from '../../lib/clock';
import { Field, GhostButton, PrimaryButton } from '../../ui/controls';
import { Well } from '../../ui/Panel';
import { Sheet } from '../../ui/Sheet';
import { Text } from '../../ui/Text';
import { useColorway, useScreen } from '../../ui/theme';
import { useOwnCountdown } from '../deck/countdown';
import { useKeyCode, useKeyTime } from '../deck/otpClock';
import { type ConfirmRequest, ConfirmSheet } from '../settings/ConfirmSheet';
import { unheardNote } from './addFlow';
import { showDone, showFailure } from './feedback';
import { accountName, spacedCode } from './format';

export function AccountSheet({ account, onClose }: { account: AccountView | null; onClose: () => void }) {
  // Keep showing the last account while the sheet animates away.
  const [shown, setShown] = useState(account);
  if (account && account !== shown) setShown(account);
  return (
    <Sheet visible={!!account} onClose={onClose} title={shown ? accountName(shown) : undefined} subtitle={shown?.label} maxWidth={560}>
      {shown ? <AccountDetail key={shown.id} account={shown} onDeleted={onClose} /> : null}
    </Sheet>
  );
}

function AccountDetail({ account, onDeleted }: { account: AccountView; onDeleted: () => void }) {
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const name = accountName(account);

  const askDelete = () =>
    setConfirm({
      title: `Delete ${name}?`,
      message:
        `Codes for ${account.label || name} stop working here and on your other devices. ` +
        `Turn off two-factor at ${name} first, or you may not be able to sign in there.`,
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: () => {
        vaultActions
          .deleteAccount(account.id)
          .then(() => {
            onDeleted();
            showDone(`Deleted ${name}`);
          })
          .catch((e: unknown) => showFailure(`Could not delete ${name}`, e));
      },
    });

  return (
    <>
      <LiveCode account={account} />
      <TypeOnComputer account={account} />
      <RenameForm account={account} />
      <View style={{ gap: 8 }}>
        <Text variant="label" tone="dim">
          Remove
        </Text>
        <View style={{ alignItems: 'flex-start' }}>
          <GhostButton danger icon="trash" label="Delete account" onPress={askDelete} />
        </View>
      </View>
      <ConfirmSheet request={confirm} onClose={() => setConfirm(null)} />
    </>
  );
}

function LiveCode({ account }: { account: AccountView }) {
  const time = useKeyTime(account.id, true);
  const code = useKeyCode(account.id, time);
  return (
    <Well style={{ padding: 18, gap: 10 }}>
      {code !== null && time.period > 0 ? (
        <TimedCode key={time.period} code={code} period={time.period} runsOut={time.runsOut} />
      ) : (
        <>
          <Digits code={code} />
          <Note>{code === null ? 'Unlock the vault to see the code.' : 'Stays until you use it.'}</Note>
        </>
      )}
    </Well>
  );
}

/** The code that is valid now and the time it has left. It turns copper before it changes, so nobody types a stale one. */
function TimedCode({ code, period, runsOut }: { code: string; period: number; runsOut: boolean }) {
  const cw = useColorway();
  const moves = useOwnCountdown(period);
  const second = useSecond(true);
  return (
    <>
      <Animated.View style={moves.code}>
        <Digits code={code} runsOut={runsOut} />
      </Animated.View>
      <View style={[styles.bar, { backgroundColor: cw.sel }]}>
        <Animated.View style={[styles.left, { backgroundColor: runsOut ? cw.warn : cw.ring }, moves.bar]} />
      </View>
      <Note>{`New code in ${period - (second % period)} s`}</Note>
    </>
  );
}

function Digits({ code, runsOut }: { code: string | null; runsOut?: boolean }) {
  const cw = useColorway();
  const { compact } = useScreen();
  return (
    <Text
      selectable
      accessibilityLabel={code ? `Code ${code.split('').join(' ')}` : 'No code'}
      style={{ fontSize: compact ? 40 : 48, lineHeight: compact ? 48 : 56, letterSpacing: 2, color: runsOut ? cw.warn : cw.text }}
      weight="medium"
      variant="mono"
    >
      {code ? spacedCode(code) : '– – –'}
    </Text>
  );
}

function Note({ children }: { children: string }) {
  return (
    <Text variant="caption" tone="dim" accessibilityLiveRegion="polite">
      {children}
    </Text>
  );
}

function TypeOnComputer({ account }: { account: AccountView }) {
  const online = useVaultPart((v) => v.computerOnline);
  const computer = useVaultPart((v) => v.storage.computerName) ?? 'the computer';
  const [busy, setBusy] = useState(false);
  const typeCode = async () => {
    setBusy(true);
    try {
      await vaultActions.typeCode(account.id);
      showDone(`Typed the ${accountName(account)} code on ${computer}`);
    } catch (e) {
      showFailure(`Could not type the code on ${computer}`, e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 8 }}>
      <PrimaryButton label={`Type on ${computer}`} icon="keyboard" disabled={!online} busy={busy} onPress={() => void typeCode()} />
      <Text variant="caption" tone="dim">
        {online
          ? 'Types only the digits where the cursor is on the computer.'
          : `${computer} is offline. Read the code from here, or connect it to type the code.`}
      </Text>
    </View>
  );
}

function RenameForm({ account }: { account: AccountView }) {
  const [issuer, setIssuer] = useState(account.issuer);
  const [label, setLabel] = useState(account.label);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const changed = issuer.trim() !== account.issuer || label.trim() !== account.label;
  const named = !!(issuer.trim() || label.trim());
  // A rename writes the whole record, secret included, under the current key.
  const askThenSave = () => {
    const unheard = unheardNote(vaultNow().warnings);
    if (!unheard) return void save();
    setConfirm({ title: 'Save anyway?', message: unheard, confirmLabel: 'Save anyway', onConfirm: () => void save() });
  };
  const save = async () => {
    setBusy(true);
    try {
      await vaultActions.renameAccount(account.id, issuer.trim(), label.trim());
      showDone('Saved the new name');
    } catch (e) {
      showFailure('Could not rename the account', e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 14 }}>
      <Field label="Name on the key" value={issuer} onChangeText={setIssuer} placeholder="GitHub" />
      <Field label="Account" value={label} onChangeText={setLabel} placeholder="you@example.com" autoCapitalize="none" />
      {named ? null : (
        <Text variant="caption" tone="danger">
          Give the account a name so you can tell it apart.
        </Text>
      )}
      <View style={{ alignItems: 'flex-start' }}>
        <GhostButton icon="pencil" label={busy ? 'Saving…' : 'Save name'} disabled={!changed || !named || busy} onPress={askThenSave} />
      </View>
      <ConfirmSheet request={confirm} onClose={() => setConfirm(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { height: 4, borderRadius: 2, overflow: 'hidden' },
  left: { height: '100%', borderRadius: 2, transformOrigin: 'left' },
});

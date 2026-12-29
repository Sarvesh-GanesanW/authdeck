/** The Accounts section: search, one row per account, and the detail sheet for the tapped one. */
import { memo, useCallback, useDeferredValue, useState } from 'react';
import { ScrollView, TextInput, View } from 'react-native';

import type { AccountView } from '../../auth/contract';
import { useAuthUi } from '../../auth/ui';
import { deckBridge } from '../../platform/device';
import { FieldFace, GhostButton, TOUCH, useFieldText } from '../../ui/controls';
import { Glyph } from '../../ui/Icon';
import { Soon } from '../../ui/moves';
import { Pieces } from '../../ui/stands';
import { Text } from '../../ui/Text';
import { useColorway, useScreen } from '../../ui/theme';
import { AccountSheet } from './AccountSheet';
import { accountDetail, accountGlyph, accountName, accountTag, matchesSearch } from './format';
import { EmptyNote, Hint, ItemRow, SECTION_GAP, SectionWell, Tag } from './parts';
import { vaultFeatures } from '../../vault/features';

/** A row with the gap under it. */
const ROW_H = 74;

/** Memoised: the vault is published anew after every sync. */
export const AccountsSection = memo(function AccountsSection({ accounts, fill }: { accounts: AccountView[]; fill: boolean }) {
  const { height } = useScreen();
  const [typed, setTyped] = useState('');
  // The letters come first; the list follows when there is time.
  const query = useDeferredValue(typed);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = accounts.find((a) => a.id === openId) ?? null;
  const shown = accounts.filter((a) => matchesSearch(a, query));

  const rows = (
    <Pieces items={shown} first={Math.ceil(height / ROW_H) - 2}>
      {(account) => <AccountRow key={account.id} account={account} onOpen={setOpenId} />}
    </Pieces>
  );

  const list =
    accounts.length === 0 ? (
      <NoAccounts />
    ) : shown.length === 0 ? (
      <EmptyNote icon="search" title={`Nothing matches "${query.trim()}"`}>
        <Text variant="caption" tone="dim" center>
          {vaultFeatures.multiDevice ? 'Search looks in the site name, the account and the team.' : 'Search looks in the site name and the account.'}
        </Text>
      </EmptyNote>
    ) : (
      rows
    );

  return (
    <SectionWell title="Accounts" style={fill ? { flex: 1, minHeight: 0 } : null}>
      {accounts.length > 0 ? <SearchField value={typed} onChange={setTyped} /> : null}
      <Soon style={[{ gap: SECTION_GAP }, fill ? { flex: 1, minHeight: 0 } : null]}>
        {fill ? (
          <ScrollView
            style={{ flex: 1, marginHorizontal: -6 }}
            contentContainerStyle={{ gap: SECTION_GAP, paddingHorizontal: 6, paddingBottom: 4 }}
            showsVerticalScrollIndicator={false}
          >
            {list}
          </ScrollView>
        ) : (
          list
        )}
        <Hint style={{ marginTop: 4 }}>
          {deckBridge
            ? 'Codes are made in this deck. The app you type into only ever receives the digits of the key you click.'
            : 'Codes are made on this device. The computer only ever receives the digits you type with a key.'}
        </Hint>
      </Soon>
      <AccountSheet account={open} onClose={() => setOpenId(null)} />
    </SectionWell>
  );
});

const AccountRow = memo(function AccountRow({ account, onOpen }: { account: AccountView; onOpen: (id: string) => void }) {
  const press = useCallback(() => onOpen(account.id), [onOpen, account.id]);
  return (
    <ItemRow
      icon={accountGlyph(account)}
      title={accountName(account)}
      detail={accountDetail(account)}
      detailLines={2}
      trailing={<Tag label={accountTag(account)} />}
      onPress={press}
      accessibilityLabel={`${accountName(account)}, ${account.label}`}
    />
  );
});

function NoAccounts() {
  const open = useAuthUi((s) => s.open);
  return (
    <EmptyNote icon="key" title="No accounts yet">
      <Text variant="caption" tone="dim" center>
        {deckBridge
          ? 'Paste the setup link a site shows when you turn on two-factor, or move your accounts over from Google Authenticator.'
          : 'Scan the QR code a site shows when you turn on two-factor, or move your accounts over from Google Authenticator.'}
      </Text>
      <View style={{ marginTop: 6 }}>
        <GhostButton small icon="plus" label="Add an account" onPress={() => open('add-account')} />
      </View>
    </EmptyNote>
  );
}

function SearchField({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const cw = useColorway();
  const text = useFieldText();
  const [focused, setFocused] = useState(false);
  return (
    <View accessibilityRole="search" style={{ flexDirection: 'row', alignItems: 'center', gap: 10, height: TOUCH, paddingLeft: 12, paddingRight: 6 }}>
      <FieldFace focused={focused} />
      <Glyph name="search" size={18} color={cw.textFaint} />
      <TextInput
        value={value}
        onChangeText={onChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder="Search accounts"
        placeholderTextColor={cw.textFaint}
        selectionColor={cw.ring}
        keyboardAppearance={cw.dark ? 'dark' : 'light'}
        accessibilityLabel="Search accounts"
        autoCorrect={false}
        autoCapitalize="none"
        clearButtonMode="while-editing"
        style={[text, { flex: 1, minWidth: 0, height: '100%', paddingVertical: 0 }]}
      />
    </View>
  );
}

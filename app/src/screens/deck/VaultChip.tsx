/**
 * The vault's state in the deck header, shown on pages with 2FA keys: a few words
 * ("Vault open, locks in 4 min", or "Locked") that opens the vault, and a Lock button.
 */
import { View } from 'react-native';

import { useAuthUi } from '../../auth/ui';
import { useVaultPart, vaultActions } from '../../auth/useVault';
import { useClock } from '../../lib/clock';
import { haptics } from '../../lib/haptics';
import { locksInText } from '../../lib/describe';
import { Press } from '../../ui/controls';
import { Glyph } from '../../ui/Icon';
import { Appear } from '../../ui/moves';
import { Text } from '../../ui/Text';
import { useColorway, useScreen } from '../../ui/theme';
import { HeaderButton, headerMetrics } from './HeaderButton';

/** Below this width a tablet's header holds only the short forms phones have. */
const NARROW_HEADER_W = 720;

/** The words and, while the vault is open, the Lock button. Nothing when there is no vault. */
export function VaultControls({ compact: phone }: { compact: boolean }) {
  const status = useVaultPart((v) => v.status);
  const locksAt = useVaultPart((v) => v.locksAt);
  const { width } = useScreen();
  const compact = phone || width < NARROW_HEADER_W;
  if (status === 'none') return null;
  const open = status === 'open';
  // While the vault is still being read its place is kept, so the page tabs don't make room a moment after the start.
  const unread = status === 'loading';
  return (
    <Appear
      aria-hidden={unread}
      importantForAccessibility={unread ? 'no-hide-descendants' : 'auto'}
      accessibilityElementsHidden={unread}
      pointerEvents={unread ? 'none' : 'auto'}
      style={{ flexDirection: 'row', alignItems: 'center', gap: headerMetrics(phone).gap, flexShrink: 0 }}
    >
      <View style={{ opacity: unread ? 0 : 1 }}>
        <VaultChip compact={compact} open={open} locksAt={locksAt} />
      </View>
      {open ? (
        <HeaderButton
          label="Lock"
          icon="lock"
          iconOnly={compact}
          compact={compact}
          accessibilityLabel="Lock the vault now"
          onPress={() => {
            haptics.tick();
            vaultActions.lock();
          }}
        />
      ) : null}
    </Appear>
  );
}

/** Below this width the tablet header needs the room for its page tabs. */
const ROOMY_HEADER_W = 1400;

/** The open chip's words: "Vault open, locks in 4 min", "Locks in 4 min", or "4 min" on phones. */
function chipText(lockText: string | null, room: 'full' | 'short' | 'phone'): string {
  if (!lockText) return room === 'full' ? 'Vault open' : 'Open';
  if (room === 'phone') return lockText.replace('locks in ', '');
  if (room === 'short') return lockText.charAt(0).toUpperCase() + lockText.slice(1);
  return `Vault open, ${lockText}`;
}

function VaultChip({ compact, open, locksAt }: { compact: boolean; open: boolean; locksAt: number | null }) {
  const cw = useColorway();
  const { width } = useScreen();
  const m = headerMetrics(compact);
  // Asked every second, drawn anew only when the words change.
  const locksIn = useClock(open && locksAt !== null, (second) => (locksAt === null ? '' : locksInText(locksAt, second * 1000)));
  const lockText = open && locksIn ? locksIn : null;
  const text = !open ? 'Locked' : chipText(lockText, compact ? 'phone' : width < ROOMY_HEADER_W ? 'short' : 'full');
  const spoken = !open ? 'Vault locked' : lockText ? `Vault open, ${lockText}` : 'Vault open';
  return (
    <Press
      onPress={() => useAuthUi.getState().open('vault')}
      accessibilityRole="button"
      accessibilityLabel={`${spoken}. Opens the vault`}
      style={{
        height: m.control,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        paddingHorizontal: compact ? 6 : 10,
        flexShrink: 0,
      }}
    >
      <Glyph name={open ? 'lock-open' : 'lock'} size={18} color={open ? cw.ok : cw.textDim} />
      <Text variant="label" weight="medium" tone="dim" numberOfLines={1}>
        {text}
      </Text>
    </Press>
  );
}

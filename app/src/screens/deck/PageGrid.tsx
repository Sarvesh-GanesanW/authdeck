/**
 * One page of keys fitted to the space it has. In edit mode the empty places show as dashed outlines
 * with a plus, and keys can be dragged; otherwise the tray is left alone.
 */
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { LayoutAnimationConfig, useSharedValue } from 'react-native-reanimated';

import { IN_DECK, TAP_START } from '../../platform/deviceNoun';
import type { Platform } from '../../protocol';
import type { Page } from '../../state/model';
import { useStore } from '../../state/store';
import { Art, Pictured } from '../../ui/art';
import { Press } from '../../ui/controls';
import { Glyph } from '../../ui/Icon';
import { BIG_KEY } from '../../ui/keySize';
import { Plate } from '../../ui/paper';
import { useColorway } from '../../ui/theme';
import { Text } from '../../ui/Text';
import { DeckKeyView, type KeyHandlers } from './DeckKeyView';
import { deskKey, type Geo, gridGeometry, previewSlot, slotOrigin } from './grid';
import { pageCells } from './twoFaPage';

interface Props {
  agentId: string;
  page: Page;
  width: number;
  height: number;
  editing: boolean;
  /** The page on screen, as opposed to a neighbour waiting off to the side. */
  current: boolean;
  selectedId: string | null;
  dimmed: boolean;
  platform: Platform;
  showSublegend: boolean;
  onKeyPress: (pageId: string, index: number) => void;
  onKeyMenu: KeyHandlers['onMenu'];
  onKeyRemove: (pageId: string, index: number) => void;
  onSocketPress: (pageId: string, index: number) => void;
  /** An empty spot on a 2FA page was tapped. */
  onAddAccount: (pageId: string, index: number) => void;
}

export const PageGrid = memo(function PageGrid(props: Props) {
  const { agentId, page, width, height, editing, current, selectedId, dimmed, platform, showSublegend } = props;
  // A 2FA page lays out only what it holds (pageCells); a normal page, all its slots.
  const { cells, shown } = pageCells(page, editing);
  const geo = useMemo(() => gridGeometry(cells, width, height, IN_DECK ? deskKey(width, height) : undefined), [cells, width, height]);
  const slots = shown < page.slots.length ? page.slots.slice(0, shown) : page.slots;
  const geoSV = useSharedValue<Geo>(geo);
  const [preview, setPreview] = useState<{ from: number; to: number } | null>(null);

  useEffect(() => {
    geoSV.value = geo;
  }, [geo, geoSV]);
  useEffect(() => {
    if (!editing) setPreview(null);
  }, [editing]);

  const { onKeyPress, onKeyRemove, onSocketPress, onAddAccount, onKeyMenu } = props;
  const pageId = page.id;
  const onPress = useCallback((i: number) => onKeyPress(pageId, i), [onKeyPress, pageId]);
  const onRemove = useCallback((i: number) => onKeyRemove(pageId, i), [onKeyRemove, pageId]);
  const isOtpPage = !!page.otp;
  // A 2FA page offers one "Add account" spot, the first empty one; its other empty spots show only while editing.
  const firstEmpty = isOtpPage && !editing ? page.slots.findIndex((k) => !k) : -1;
  const blank = !isOtpPage && !editing && page.slots.every((k) => !k);
  const onSocket = useCallback(
    (i: number) => (isOtpPage ? onAddAccount(pageId, i) : onSocketPress(pageId, i)),
    [isOtpPage, onAddAccount, onSocketPress, pageId],
  );
  const onHover = useCallback((from: number, to: number) => setPreview({ from, to }), []);
  const onDrop = useCallback(
    (from: number, to: number) => {
      setPreview(null);
      if (from !== to) useStore.getState().moveKey(agentId, pageId, from, to);
    },
    [agentId, pageId],
  );

  return (
    <LayoutAnimationConfig skipEntering skipExiting>
      <View style={{ width, height }}>
        {slots.map((k, i) =>
          !k && (editing || i === firstEmpty) ? (
            <EmptyPlace key={`s${i}`} geo={geo} slot={i} addsAccount={isOtpPage} onPress={onSocket} />
          ) : null,
        )}
        {blank ? <BlankPage /> : null}
        {slots.map((k, i) =>
          k ? (
            <DeckKeyView
              key={k.id}
              data={k}
              index={i}
              slot={preview ? previewSlot(i, preview.from, preview.to) : i}
              geo={geo}
              geoSV={geoSV}
              editing={editing}
              selected={editing && k.id === selectedId}
              dimmed={dimmed}
              // Only a 2FA key's face changes with this; other keys skip re-rendering on a page switch.
              ticking={current && !!k.otp}
              platform={platform}
              showSublegend={showSublegend}
              onPress={onPress}
              onMenu={onKeyMenu}
              onRemove={onRemove}
              onHover={onHover}
              onDrop={onDrop}
            />
          ) : null,
        )}
      </View>
    </LayoutAnimationConfig>
  );
});

/** A page without keys, until somebody edits it. */
function BlankPage() {
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
      <Pictured art={<Art name="empty" />}>
        <Text variant="heading">No keys on this page</Text>
        <Text tone="dim" center>
          {TAP_START} Edit to add some.
        </Text>
      </Pictured>
    </View>
  );
}

/**
 * An empty place on the tray: an "add key" button in edit mode; on a 2FA page it always offers to
 * add an account. Memoised, so a page switch, which re-renders the page, leaves the places alone.
 */
const EmptyPlace = memo(function EmptyPlace({
  geo,
  slot,
  addsAccount,
  onPress,
}: {
  geo: Geo;
  slot: number;
  addsAccount: boolean;
  onPress: (slot: number) => void;
}) {
  const cw = useColorway();
  const { x, y } = slotOrigin(geo, slot);
  const big = Math.min(geo.cellW, geo.cellH) >= BIG_KEY;
  return (
    <Press
      onPress={() => onPress(slot)}
      accessibilityLabel={addsAccount ? 'Add account' : `Add a key in slot ${slot + 1}`}
      style={{ position: 'absolute', left: x, top: y, width: geo.cellW, height: geo.cellH, alignItems: 'center', justifyContent: 'center', gap: big ? 8 : 3 }}
    >
      <Plate line={cw.textFaint} dashed />
      <Glyph name="plus" size={big ? 22 : 18} color={cw.textDim} />
      {addsAccount ? (
        <Text numberOfLines={1} weight="medium" color={cw.textDim} style={{ fontSize: big ? 13 : 10.5, lineHeight: big ? 18 : 14 }}>
          Add account
        </Text>
      ) : null}
    </Press>
  );
});

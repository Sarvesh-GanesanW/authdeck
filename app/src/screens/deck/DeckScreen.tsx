/**
 * The deck: a header (pages, computer, Edit, settings) over a tray of dotted paper with the keys, which
 * reaches to every edge of the screen. Pages swipe; Edit lets the keys be changed, added, dragged and
 * removed; holding a key opens a menu. When the computer drops, the keys lose their colours.
 */
import { Fragment, type RefObject, useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Dimensions, type HostInstance, type LayoutChangeEvent, StyleSheet, View } from 'react-native';
import { type SharedValue, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { AccountView } from '../../auth/contract';
import { useAuthUi, vaultIsOpen } from '../../auth/ui';
import { useVaultPart, vaultActions, vaultNow } from '../../auth/useVault';
import { haptics } from '../../lib/haptics';
import { sounds } from '../../lib/sounds';
import { connection } from '../../net/connection';
import { useLive } from '../../state/live';
import { type Deck, type DeckKey, MAX_SLOTS, type Page, newId } from '../../state/model';
import { entryFor, needsRepair, useActiveComputer, useActiveDeck, useStore } from '../../state/store';
import { withAccountKeys } from '../../state/templates';
import { useUi } from '../../state/ui';
import { LONG, timings } from '../../theme/motion';
import { IN_DECK } from '../../platform/deviceNoun';
import { ContextMenu, type MenuItem, type Point, type Rect } from '../../ui/ContextMenu';
import { useInert, webProps } from '../../ui/keyboard';
import { useBack } from '../../ui/useBack';
import { PrimaryButton } from '../../ui/controls';
import { Keycap } from '../../ui/Keycap';
import { Art, Pictured, Sign } from '../../ui/art';
import { Appear } from '../../ui/moves';
import { Panel } from '../../ui/Panel';
import { useLast } from '../../ui/Sheet';
import { DottedPaper, LINE } from '../../ui/paper';
import { Text } from '../../ui/Text';
import { useColorway, useScreen } from '../../ui/theme';
import { KeyInspectorPane, KeyInspectorSheet } from '../edit/KeyInspector';
import { PageSettingsSheet } from '../edit/PageSettingsSheet';
import { ComputerSheet } from '../settings/ComputerSheet';
import { SettingsSheet } from '../settings/SettingsSheet';
import { CountdownMoves } from './countdown';
import { Fill, HeaderButton, HeaderPlateButton, headerMetrics } from './HeaderButton';
import { MoveKeySheet } from './MoveKeySheet';
import { otpFaces } from './OtpFace';
import { OutputSheet } from './OutputSheet';
import { PageGrid } from './PageGrid';
import { PageTabs } from './PageTabs';
import { Pager } from './Pager';
import { type HeaderRoom, pillDotOnly } from './headerRoom';
import { StatusPill } from './StatusPill';
import { TransferIndicator } from '../transfer/TransferIndicator';
import { useTwoFaPage } from './twoFaPage';
import { typeOtpCode } from './typeOtp';
import { useAddAccount } from './useAddAccount';
import { afterEditUnlock, mustLeaveEditing } from './editGate';
import { VaultControls } from './VaultChip';

interface KeyRef {
  pageId: string;
  index: number;
}

interface MenuState extends KeyRef {
  rect: Rect;
  at?: Point;
  key: DeckKey;
}

/** Where a key with this id sits in the deck, if anywhere. */
function findKey(deck: Deck | null, id: string | null): KeyRef | null {
  if (!deck || !id) return null;
  for (const page of deck.pages) {
    const index = page.slots.findIndex((k) => k?.id === id);
    if (index >= 0) return { pageId: page.id, index };
  }
  return null;
}

const clampIndex = (i: number, count: number) => Math.max(0, Math.min(Math.max(0, count - 1), i));

/** Widest the computer's block grows with a long name before ending it in an ellipsis. */
const PILL_MAX_PHONE = 200;
const PILL_MAX_TABLET = 320;

/** How long keys stay hidden after the window changes if the plate is never measured again. */
const PLATE_SETTLE_MS = 2000;

/** A page shows the vault controls when it is a 2FA page or holds a 2FA key. */
function hasOtp(page: Page | undefined): boolean {
  return !!page && (!!page.otp || page.slots.some((k) => !!k?.otp));
}

export function DeckScreen() {
  const computer = useActiveComputer();
  const deck = useActiveDeck();
  const ready = !!deck && deck.pages.length > 0;
  const shown = computer ? `${computer.agentId} ${ready}` : '';
  // The one the app starts with is there. Another computer's deck, or one that has just been built, comes softly.
  const first = useRef<string | null>(shown);
  if (first.current !== shown) first.current = null;
  if (!computer) return null;
  return (
    <Appear key={shown} there={first.current !== null} style={{ flex: 1 }}>
      {ready ? <Deck agentId={computer.agentId} name={computer.name} deck={deck} /> : <SettingUp name={computer.name} />}
    </Appear>
  );
}

function Deck({ agentId, name, deck }: { agentId: string; name: string; deck: Deck }) {
  const cw = useColorway();
  const screen = useScreen();
  const insets = useSafeAreaInsets();
  const { compact, wide } = screen;
  // A phone held upright stacks the header in two rows; on its side the height is short, so the
  // header takes one row, as on a tablet, and the keys get the height.
  const twoRowHeader = compact && !screen.landscape;
  const m = headerMetrics(compact);

  const computer = useActiveComputer();
  const platform = computer?.platform ?? 'macos';
  const sublegends = useStore((s) => s.settings.sublegends);
  const storedIndex = useStore((s) => entryFor(s.pageIndex, agentId) ?? 0);
  const status = useLive((s) => s.status);
  const vaultStatus = useVaultPart((v) => v.status);
  const appLock = useVaultPart((v) => v.appLock);

  const pages = deck.pages;
  const index = clampIndex(storedIndex, pages.length);

  const pos = useSharedValue(index);
  const target = useSharedValue(index);
  // The plate's size and the window it was measured in: after a rotation the window changes first and
  // the plate is measured a moment later, so keys sized for the old plate would spill out of it.
  const [plate, setPlate] = useState({ width: 0, height: 0, window: '' });
  const windowKey = `${screen.width}x${screen.height}`;
  const [settledWindow, setSettledWindow] = useState(windowKey);

  const [editing, setEditing] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  /** The menu of the page itself: the right mouse button on its tab or beside its keys. */
  const [pageMenu, setPageMenu] = useState<{ pageId: string; at: Point } | null>(null);
  const [moving, setMoving] = useState<KeyRef & { label: string } | null>(null);
  const [pageOptions, setPageOptions] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showComputers, setShowComputers] = useState(false);

  // Their sheets are still there while they leave.
  const lastMoving = useLast(moving);
  const lastPageOptions = useLast(pageOptions);

  const deckRef = useRef(deck);
  deckRef.current = deck;
  const editingRef = useRef(editing);
  editingRef.current = editing;

  const goTo = useCallback(
    (i: number) => {
      // Counted in the store: a page that was added a moment ago is not in this render yet.
      const to = clampIndex(i, (entryFor(useStore.getState().decks, agentId) ?? deckRef.current).pages.length);
      // The slide starts first, so the re-render the new index causes runs while it moves.
      target.value = to;
      pos.value = withTiming(to, timings.open);
      useStore.getState().setPageIndex(agentId, to);
    },
    [agentId, pos, target],
  );
  const onSwiped = useCallback((i: number) => useStore.getState().setPageIndex(agentId, i), [agentId]);

  // Pages removed or reordered elsewhere: keep the stored index and the pager in range.
  useEffect(() => {
    if (storedIndex !== index) useStore.getState().setPageIndex(agentId, index);
    if (target.value !== index) {
      target.value = index;
      pos.value = withTiming(index, timings.open);
    }
  }, [agentId, index, storedIndex, pos, target]);

  const selected = findKey(deck, editing ? selectedId : null);
  // A selection that no longer exists (removed, undone elsewhere) is dropped.
  useEffect(() => {
    if (selectedId && !findKey(deck, selectedId)) setSelectedId(null);
  }, [deck, selectedId]);

  const lastSelected = useRef<KeyRef | null>(null);
  if (selected) lastSelected.current = selected;

  const stopEditing = useCallback(() => {
    setEditing(false);
    setSelectedId(null);
  }, []);

  /** Runs a change to the deck's keys once app lock (if on) has been passed; see editGate.ts. */
  const guarded = useCallback((change: () => void) => {
    void afterEditUnlock(vaultActions.requireUnlock, change, (message) =>
      useLive.getState().showToast({ tone: 'info', title: 'The deck stays as it is', detail: message }),
    );
  }, []);
  // Page settings can be open outside edit mode (a long press on a tab), so they close on lock too.
  const leaveEditing = mustLeaveEditing(editing || pageOptions !== null, { appLock, status: vaultStatus });
  useEffect(() => {
    if (!leaveEditing) return;
    stopEditing();
    setPageOptions(null);
  }, [leaveEditing, stopEditing]);

  // Pairing covers the deck. Whatever was open over it goes down while that page comes, and the deck isn't
  // being changed any more. What was opened from those sheets goes with them, as soon as they are out of sight.
  const pairing = useUi((s) => s.pairing);
  const [sheetsOf, setSheetsOf] = useState(0);
  useEffect(() => {
    if (!pairing) return;
    stopEditing();
    setMenu(null);
    setPageMenu(null);
    setMoving(null);
    setPageOptions(null);
    setShowSettings(false);
    setShowComputers(false);
    setTimeout(() => setSheetsOf((n) => n + 1), LONG);
  }, [pairing, stopEditing]);

  const covered = useAuthUi(vaultIsOpen) || pairing;
  // The menu, then the key being edited, then editing.
  useBack(!covered, () => {
    if (menu) setMenu(null);
    else if (selectedId) setSelectedId(null);
    else if (editing) stopEditing();
    else return false;
    return true;
  });

  const removeKey = useCallback(
    (pageId: string, index: number) => {
      const p = deckRef.current.pages.find((x) => x.id === pageId);
      const key = p?.slots[index];
      if (!p || !key) return;
      haptics.tick();
      useStore.getState().setKey(agentId, pageId, index, null);
      setSelectedId((id) => (id === key.id ? null : id));
      useLive.getState().showToast({
        tone: 'info',
        title: `Removed ${key.label || 'the key'}`,
        action: {
          label: 'Undo',
          run: () => {
            const now = entryFor(useStore.getState().decks, agentId)?.pages.find((x) => x.id === pageId);
            if (!now) return;
            const at = now.slots[index] === null ? index : now.slots.indexOf(null);
            if (at >= 0) useStore.getState().setKey(agentId, pageId, at, key);
            else if (now.slots.length < MAX_SLOTS) {
              useStore.getState().resizePage(agentId, pageId, now.slots.length + 1);
              useStore.getState().setKey(agentId, pageId, now.slots.length, key);
            }
          },
        },
      });
    },
    [agentId],
  );

  const duplicateKey = useCallback(
    (pageId: string, index: number) => {
      const p = deckRef.current.pages.find((x) => x.id === pageId);
      const key = p?.slots[index];
      if (!p || !key) return;
      const copy: DeckKey = { ...key, id: newId('k') };
      const after = p.slots.findIndex((k, i) => i > index && k === null);
      const anywhere = p.slots.indexOf(null);
      const at = after >= 0 ? after : anywhere;
      if (at >= 0) {
        useStore.getState().setKey(agentId, pageId, at, copy);
      } else if (p.slots.length < MAX_SLOTS) {
        useStore.getState().resizePage(agentId, pageId, p.slots.length + 1);
        useStore.getState().setKey(agentId, pageId, p.slots.length, copy);
      } else {
        useLive.getState().showToast({ tone: 'info', title: 'This page is full', detail: `A page holds up to ${MAX_SLOTS} keys.` });
        return;
      }
      haptics.tick();
    },
    [agentId],
  );

  const onKeyPress = useCallback(
    (pageId: string, i: number) => {
      const p = deckRef.current.pages.find((x) => x.id === pageId);
      const key = p?.slots[i];
      if (!p || !key) return;
      if (editingRef.current) {
        haptics.tick();
        sounds.tick();
        setSelectedId(key.id);
        return;
      }
      haptics.press();
      if (key.otp) void typeOtpCode(key, vaultNow(), name);
      else void connection.runKey(key, p);
    },
    [name],
  );

  // New accounts from an empty spot on a 2FA page land in that spot (and the ones after it).
  const addTarget = useRef<{ pageId: string; index: number } | null>(null);
  const startAddAccount = useAddAccount((added: AccountView[]) => {
    const target = addTarget.current;
    addTarget.current = null;
    if (!target) return;
    const { updatePage } = useStore.getState();
    let left = 0;
    updatePage(agentId, target.pageId, (p) => {
      const placed = withAccountKeys(p, added, target.index);
      left = placed.left;
      return placed.page;
    });
    if (left > 0) {
      useLive
        .getState()
        .showToast({
          tone: 'info',
          title: 'This page is full',
          detail: `${left === 1 ? 'One account' : `${left} accounts`} did not fit. A page holds up to ${MAX_SLOTS} keys; add them on another page.`,
        });
    }
  });
  const onAddAccount = useCallback(
    (pageId: string, i: number) => {
      haptics.tick();
      guarded(() => {
        addTarget.current = { pageId, index: i };
        startAddAccount();
      });
    },
    [startAddAccount, guarded],
  );

  // Only the tray is asked where it is: it never moves. Of what has just moved, such as a page that was
  // swiped, React still believes the old place for a second or so.
  const tray = useRef<HostInstance>(null);
  const onKeyMenu = useCallback(
    (pageId: string, i: number, box: Rect, at?: Point) => {
      const p = deckRef.current.pages[clampIndex(entryFor(useStore.getState().pageIndex, agentId) ?? 0, deckRef.current.pages.length)];
      const key = p?.slots[i];
      // A key that was held on a page that is just leaving goes with it.
      if (p?.id !== pageId || !key) return;
      tray.current?.measureInWindow((x, y) => setMenu({ pageId: p.id, index: i, rect: { ...box, x: x + box.x, y: y + box.y }, at, key }));
    },
    [agentId],
  );

  const onSocketPress = useCallback(
    (pageId: string, i: number) => {
      haptics.tick();
      guarded(() => {
        const key: DeckKey = { id: newId('k'), label: '', icon: { kind: 'none' }, color: 'alpha', action: null };
        useStore.getState().setKey(agentId, pageId, i, key);
        setSelectedId(key.id);
      });
    },
    [agentId, guarded],
  );

  const addPage = () => {
    const id = useStore.getState().addPage(agentId, `Page ${deckRef.current.pages.length + 1}`);
    const at = entryFor(useStore.getState().decks, agentId)?.pages.findIndex((p) => p.id === id) ?? -1;
    if (at >= 0) goTo(at);
    setPageOptions(id);
  };

  const menuItems: MenuItem[] = menu
    ? [
        {
          label: 'Edit key',
          icon: 'pencil',
          onSelect: () =>
            guarded(() => {
              setEditing(true);
              setSelectedId(menu.key.id);
            }),
        },
        { label: 'Duplicate', icon: 'copy', onSelect: () => guarded(() => duplicateKey(menu.pageId, menu.index)) },
        ...(pages.length > 1
          ? [
              {
                label: 'Move to page',
                icon: 'square-arrow-right' as const,
                onSelect: () => setMoving({ pageId: menu.pageId, index: menu.index, label: menu.key.label }),
              },
            ]
          : []),
        { label: 'Remove', icon: 'trash', destructive: true, onSelect: () => removeKey(menu.pageId, menu.index) },
      ]
    : [];

  const openPageOptions = (pageId: string) => {
    // Page settings change the page's folder, its linked app and its keys (Make 2FA page), so outside
    // edit mode they ask for the same unlock as editing.
    if (editing) setPageOptions(pageId);
    else guarded(() => setPageOptions(pageId));
  };
  const pageMenuItems: MenuItem[] = pageMenu
    ? [
        editing
          ? { label: 'Done editing', icon: 'check', onSelect: stopEditing }
          : { label: 'Edit keys', icon: 'pencil', onSelect: () => guarded(() => setEditing(true)) },
        { label: 'Page settings', icon: 'sliders-horizontal', onSelect: () => openPageOptions(pageMenu.pageId) },
        { label: 'Add page', icon: 'plus', onSelect: () => (editing ? addPage() : guarded(addPage)) },
        { label: 'Settings', icon: 'settings', onSelect: () => setShowSettings(true) },
      ]
    : [];
  /** The right mouse button anywhere on the deck that has no menu of its own. */
  const onDeckMenu = (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    // Sheets are drawn elsewhere but report here too, and fields keep the menu for text.
    if (!(e.currentTarget as HTMLElement).contains(target) || target.closest('input,textarea')) return;
    e.preventDefault();
    const page = pages[index];
    if (page) setPageMenu({ pageId: page.id, at: { x: e.clientX, y: e.clientY } });
  };

  const paneOpen = wide && editing && !!selected;
  const dimmed = status !== 'online';
  const showSublegend = sublegends && !compact;
  const sized = useCallback((width: number, height: number) => {
    const shown = Dimensions.get('window');
    const window = `${shown.width}x${shown.height}`;
    const same = (a: number, b: number) => Math.abs(a - b) < 0.1;
    setPlate((p) => (same(p.width, width) && same(p.height, height) && p.window === window ? p : { width, height, window }));
  }, []);
  const onPlateLayout = (e: LayoutChangeEvent) => sized(e.nativeEvent.layout.width, e.nativeEvent.layout.height);
  // How large the plate is, is known before anything is drawn. Asked right then, the keys come with the page and not
  // a moment after it.
  const plateBox = useRef<HostInstance>(null);
  useLayoutEffect(() => {
    const { width, height } = plateBox.current?.getBoundingClientRect() ?? { width: 0, height: 0 };
    if (width > 0 && height > 0) sized(width, height);
  }, [sized]);
  // Keys show once the plate is measured for this window. Should no new measure come (the plate kept
  // its size), they show anyway after a moment.
  useEffect(() => {
    const timer = setTimeout(() => setSettledWindow(windowKey), PLATE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [windowKey]);
  const plateCurrent = plate.window === windowKey || settledWindow === windowKey;

  // The tray runs under the screen's rounded corners and cutouts; its keys keep clear of them.
  const pagePad = compact ? 14 : 24;
  const trayPad = {
    left: pagePad + insets.left,
    right: pagePad + (paneOpen ? 0 : insets.right),
    top: pagePad,
    bottom: pagePad + insets.bottom,
  };
  const gridW = Math.max(0, plate.width - trayPad.left - trayPad.right);
  const gridH = Math.max(0, plate.height - trayPad.top - trayPad.bottom);

  // A 2FA page before there is a vault says what it is for; the deck's refusal panel stands alone.
  const offerSetup = vaultStatus === 'none' && status !== 'unauthorized';
  // The page on screen changes first. The ones beside it follow when there is time.
  const editingAside = useDeferredValue(editing);
  const dimmedAside = useDeferredValue(dimmed);
  const renderPage = useCallback(
    (i: number, current: boolean) => {
      const p = deckRef.current.pages[i];
      if (!p) return null;
      const grid = (
        <PageGrid
          agentId={agentId}
          page={p}
          width={gridW}
          height={gridH}
          editing={current ? editing : editingAside}
          selectedId={selectedId}
          dimmed={current ? dimmed : dimmedAside}
          platform={platform}
          showSublegend={showSublegend}
          onKeyPress={onKeyPress}
          onKeyMenu={onKeyMenu}
          onKeyRemove={removeKey}
          onSocketPress={onSocketPress}
          onAddAccount={onAddAccount}
        />
      );
      if (!p.otp || !offerSetup) return grid;
      // Its empty spots would all say "Add account" around the panel: the plate shows just the panel.
      return (
        <View style={{ width: gridW, height: gridH }}>
          <TwoFaSetup tight={gridH < TIGHT_PLATE} />
        </View>
      );
    },
    // `deck` is listed so pages re-render when their keys change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [agentId, deck, gridW, gridH, editing, editingAside, selectedId, dimmed, dimmedAside, platform, showSublegend, onKeyPress, onKeyMenu, removeKey, onSocketPress, onAddAccount, offerSetup],
  );

  // The one-row header: every control keeps its size and only the page tabs give up width; the
  // computer's block drops its name, keeping its light, before the current tab is cut (headerRoom).
  const pillMax = compact ? PILL_MAX_PHONE : PILL_MAX_TABLET;
  const headRoom = useRef<HeaderRoom>({ tabs: 0, need: 0, fill: 0, full: 0 });
  const [pillDot, setPillDot] = useState(false);
  const pillDotRef = useRef(pillDot);
  pillDotRef.current = pillDot;
  const decidePill = useCallback(() => {
    const dot = pillDotOnly(headRoom.current, pillDotRef.current, m.control);
    if (dot !== null) setPillDot(dot);
  }, [m.control]);
  const onTabsRoom = useCallback(
    (width: number, need: number) => {
      headRoom.current.tabs = width;
      headRoom.current.need = need;
      decidePill();
    },
    [decidePill],
  );
  const onFillWidth = useCallback(
    (width: number) => {
      headRoom.current.fill = width;
      decidePill();
    },
    [decidePill],
  );
  const onPillWidth = useCallback(
    (width: number) => {
      headRoom.current.full = width;
      decidePill();
    },
    [decidePill],
  );
  useEffect(() => {
    // Two rows give the name its own row; a phone that turns upright again shows it.
    if (twoRowHeader) setPillDot(false);
    if (compact) headRoom.current.fill = 0;
  }, [twoRowHeader, compact]);

  // VaultControls draws nothing until there is a vault.
  const vaultShown = hasOtp(pages[index]) && vaultStatus !== 'none';
  const tabs = (
    <PageTabs
      pages={pages}
      index={index}
      pos={pos}
      onSelect={goTo}
      onOptions={(i) => {
        const p = pages[i];
        if (p) openPageOptions(p.id);
      }}
      onMenu={(i, at) => {
        const p = pages[i];
        if (p) setPageMenu({ pageId: p.id, at });
      }}
      editing={editing}
      compact={compact}
      stretch={twoRowHeader}
      grow={compact}
      onRoom={twoRowHeader ? undefined : onTabsRoom}
    />
  );
  const addPageButton = editing ? (
    <HeaderButton label="Add page" icon="plus" iconOnly compact={compact} onPress={addPage} />
  ) : null;
  const editButton = editing ? (
    <HeaderPlateButton filled label="Done" onPress={stopEditing} />
  ) : (
    <HeaderPlateButton
      label="Edit"
      onPress={() => {
        haptics.tick();
        guarded(() => setEditing(true));
      }}
    />
  );
  const showComputerSheet = useCallback(() => setShowComputers(true), []);
  const statusPill = <StatusPill name={name} compact={compact} dotOnly={pillDot} onPress={showComputerSheet} />;
  const settingsButton = <HeaderButton label="Settings" icon="settings" iconOnly compact={compact} onPress={() => setShowSettings(true)} />;
  const vaultControls = vaultShown ? <VaultControls compact={compact} /> : null;
  const transferIndicator = <TransferIndicator compact={compact} />;

  const sidePad = { paddingLeft: insets.left + m.margin, paddingRight: insets.right + m.margin };
  // The computer's name and the settings sign have room of their own: in a row of their own it
  // reaches into the margin, so their ink lines up with the tabs below.
  const plainSidePad = { paddingLeft: insets.left + m.margin - 10, paddingRight: insets.right + m.margin - 10 };
  const unseen = useInert(true);

  return (
    <CountdownMoves pos={pos}>
    <View {...webProps({ onContextMenu: onDeckMenu })} style={{ flex: 1, backgroundColor: cw.page, paddingTop: insets.top + m.padY }}>
      {twoRowHeader ? (
        <>
          <View style={[{ flexDirection: 'row', alignItems: 'center', gap: m.gap, height: m.control }, plainSidePad]}>
            {statusPill}
            <Fill />
            {transferIndicator}
            {editButton}
            {settingsButton}
          </View>
          <View style={[{ flexDirection: 'row', alignItems: 'center', gap: m.gap, marginTop: m.padY }, sidePad]}>
            {tabs}
            {addPageButton}
            {vaultControls}
          </View>
        </>
      ) : (
        <View style={[{ flexDirection: 'row', alignItems: 'center', gap: m.gap, height: m.control }, sidePad]}>
          {tabs}
          {addPageButton}
          {/* On a phone the tabs bar takes the free width, so every control is one gap apart. */}
          {compact ? null : <Fill onWidth={onFillWidth} />}
          {vaultControls}
          {transferIndicator}
          {/* Only the page tabs give up width; the computer's name goes first, leaving its light. */}
          <View style={{ flexShrink: 0, maxWidth: pillMax }}>{statusPill}</View>
          {editButton}
          {settingsButton}
          {/* The computer's block with its name, unseen, to know how wide it would be. */}
          <View
            ref={unseen}
            pointerEvents="none"
            aria-hidden
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{ position: 'absolute', left: 0, top: 0, opacity: 0, maxWidth: pillMax }}
            onLayout={(e) => onPillWidth(e.nativeEvent.layout.width)}
          >
            <StatusPill name={name} compact={compact} onPress={showComputerSheet} />
          </View>
        </View>
      )}

      <View
        style={{ flex: 1, flexDirection: 'row', marginTop: m.padY, borderTopWidth: LINE, borderTopColor: cw.lineStrong }}
      >
        <View style={{ flex: 1 }}>
          <DottedPaper />
          {/* Clipped so neighbouring pages never show outside the tray. */}
          <View ref={plateBox} style={{ flex: 1, overflow: 'hidden' }} onLayout={onPlateLayout}>
            {gridW > 0 && gridH > 0 ? (
              <View ref={tray} style={{ position: 'absolute', left: trayPad.left, top: trayPad.top, opacity: plateCurrent ? 1 : 0 }}>
                <Pager
                  count={pages.length}
                  index={index}
                  pos={pos}
                  target={target}
                  width={gridW}
                  height={gridH}
                  onIndex={onSwiped}
                  pageKey={(i) => pages[i]?.id ?? String(i)}
                  renderPage={renderPage}
                />
              </View>
            ) : null}
            {status === 'unauthorized' ? <Unauthorized agentId={agentId} name={name} repair={!!computer && needsRepair(computer)} /> : null}
          </View>
        </View>
        {paneOpen && selected ? (
          <KeyInspectorPane agentId={agentId} pageId={selected.pageId} index={selected.index} onClose={() => setSelectedId(null)} />
        ) : null}
      </View>

      {/* Made anew, without anything that was opened from them, when pairing covers the deck. */}
      <Fragment key={sheetsOf}>
        {!wide && lastSelected.current ? (
          <KeyInspectorSheet
            visible={editing && !!selected}
            agentId={agentId}
            pageId={(selected ?? lastSelected.current).pageId}
            index={(selected ?? lastSelected.current).index}
            onClose={() => setSelectedId(null)}
          />
        ) : null}

        <ContextMenu
          anchor={menu?.rect ?? null}
          at={menu?.at}
          label={menu?.key.label || 'Key'}
          items={menuItems}
          onClose={() => setMenu(null)}
          preview={
            menu ? (
              <Keycap
                width={menu.rect.width}
                height={menu.rect.height}
                tone={cw.caps[menu.key.color] ?? cw.caps.alpha}
                label={menu.key.label}
                icon={menu.key.icon}
                {...(menu.key.otp ? otpFaces(menu.key, cw.caps[menu.key.color] ?? cw.caps.alpha, menu.rect.width, menu.rect.height) : null)}
              />
            ) : null
          }
        />

        <ContextMenu
          anchor={pageMenu ? { ...pageMenu.at, width: 0, height: 0 } : null}
          at={pageMenu?.at}
          label="Page"
          items={pageMenuItems}
          onClose={() => setPageMenu(null)}
        />

        {lastMoving ? (
          <MoveKeySheet
            visible={moving !== null}
            keyLabel={lastMoving.label}
            pages={pages}
            fromPageId={lastMoving.pageId}
            onClose={() => setMoving(null)}
            onPick={(toPageId) => {
              if (!moving) return;
              const ok = useStore.getState().moveKeyToPage(agentId, moving.pageId, moving.index, toPageId);
              const to = deckRef.current.pages.find((p) => p.id === toPageId);
              setMoving(null);
              useLive.getState().showToast(
                ok
                  ? { tone: 'ok', title: `Moved to ${to?.name || 'the page'}` }
                  : { tone: 'info', title: `${to?.name || 'That page'} is full`, detail: `A page holds up to ${MAX_SLOTS} keys.` },
              );
            }}
          />
        ) : null}

        {lastPageOptions ? (
          <PageSettingsSheet visible={pageOptions !== null} agentId={agentId} pageId={lastPageOptions} onClose={() => setPageOptions(null)} />
        ) : null}
        <SettingsSheet visible={showSettings} onClose={() => setShowSettings(false)} />
        <ComputerSheet visible={showComputers} onClose={() => setShowComputers(false)} />
        <OutputSheet />
      </Fragment>
      <Followers agentId={agentId} deck={deck} deckRef={deckRef} editingRef={editingRef} target={target} goTo={goTo} />
    </View>
    </CountdownMoves>
  );
}

/**
 * What follows the vault and the computer to change the deck by itself. It draws nothing, and the deck
 * isn't drawn anew each time another window comes to the front on the computer.
 */
function Followers({
  agentId,
  deck,
  deckRef,
  editingRef,
  target,
  goTo,
}: {
  agentId: string;
  deck: Deck;
  deckRef: RefObject<Deck>;
  editingRef: RefObject<boolean>;
  target: SharedValue<number>;
  goTo: (page: number) => void;
}) {
  const status = useVaultPart((v) => v.status);
  const accounts = useVaultPart((v) => v.accounts);
  useTwoFaPage(agentId, deck, status, accounts);

  const autoSwitch = useStore((s) => s.settings.autoSwitch);
  const frontAppId = useLive((s) => s.focus?.appId ?? null);
  // Bring a page forward when its linked app comes to the front on the computer.
  useEffect(() => {
    if (!autoSwitch || editingRef.current || !frontAppId) return;
    const found = deckRef.current.pages.findIndex((p) => p.focusApp?.appId === frontAppId);
    if (found >= 0 && found !== target.value) goTo(found);
  }, [frontAppId, autoSwitch, goTo, target, deckRef, editingRef]);
  return null;
}

/**
 * The computer refused this device, or it was paired before the connection was encrypted:
 * ask to pair again, over the pale keys under a veil, so no word shows between the two.
 */
function Unauthorized({ agentId, name, repair }: { agentId: string; name: string; repair: boolean }) {
  const cw = useColorway();
  return (
    <Appear style={[styles.over, { backgroundColor: cw.veil }]}>
      <Panel style={{ maxWidth: 440, padding: 24, gap: 14 }}>
        <Text variant="heading">{name} needs pairing again</Text>
        <Text tone="dim">
          {repair
            ? 'AuthDeck now encrypts the connection to your computer, so each device pairs once more. Your pages stay as they are.'
            : 'The computer no longer accepts this device. Pair again to get your keys back; your pages stay as they are.'}
        </Text>
        <PrimaryButton label="Pair again" icon="link" onPress={() => useUi.getState().startPairing(null, agentId, repair ? null : 'unpaired')} />
      </Panel>
    </Appear>
  );
}

/** Below this height of the tray (a small phone on its side) the setup leaves its picture out. */
const TIGHT_PLATE = 280;

/** A 2FA page while there is no vault: what the page is for, and the authenticator's setup. */
function TwoFaSetup({ tight }: { tight: boolean }) {
  return (
    <View style={[styles.over, tight ? { padding: 0 } : null]}>
      <Pictured gap={tight ? 10 : 22} art={tight ? null : <Sign name="lock" />}>
        <Text variant="heading" center>
          2FA codes on your deck
        </Text>
        <Text tone="dim" center>
          {IN_DECK ? 'Keep your two-factor codes here and click a key to type one into the app you were in.' : 'Keep your two-factor codes here and tap a key to type one on your computer.'}
        </Text>
        <View style={{ marginTop: 14 }}>
          <PrimaryButton label="Set up" icon="lock" onPress={() => useAuthUi.getState().open('intro')} />
        </View>
      </Pictured>
    </View>
  );
}

/** Paired, but no deck yet: one is built from the computer's apps when it connects. */
function SettingUp({ name }: { name: string }) {
  const insets = useSafeAreaInsets();
  const { height } = useScreen();
  const status = useLive((s) => s.status);
  const waiting = status !== 'online';
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, paddingTop: insets.top + 24 }}>
      <DottedPaper />
      <Pictured gap={24} art={height < TIGHT_PLATE ? null : <Art name="wait" />}>
        <Text variant="heading" center>
          {waiting ? `Waiting for ${name}` : 'Setting up your deck'}
        </Text>
        <Text tone="dim" center>
          {waiting
            ? `Your starter pages are built from the apps on ${name}. Open AuthDeck Agent there.`
            : `Building starter pages from the apps on ${name}.`}
        </Text>
      </Pictured>
    </View>
  );
}

const styles = StyleSheet.create({
  over: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', padding: 24 },
});

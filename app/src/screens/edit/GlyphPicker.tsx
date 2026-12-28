/** Searchable grid of every sign, with a few coding favourites first. */
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { type ListRenderItemInfo, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { haptics } from '../../lib/haptics';
import { arriving, SHORT } from '../../theme/motion';
import { PressPlate } from '../../ui/controls';
import { Glyph, type GlyphName, resolveGlyph } from '../../ui/Icon';
import { GLYPH_NAMES } from '../../ui/signs';
import { Sheet, SheetList } from '../../ui/Sheet';
import { Later } from '../../ui/stands';
import { Text } from '../../ui/Text';
import { useColorway } from '../../ui/theme';
import { searchable } from './actionModel';
import { SearchField } from './AppPicker';
import { Notice } from './parts';

const TILE = 56;
const GAP = 8;

const SUGGESTED: GlyphName[] = [
  'terminal',
  'code',
  'braces',
  'git-branch',
  'git-pull-request',
  'git-merge',
  'git-commit-horizontal',
  'git-compare',
  'play',
  'bug',
  'bug-play',
  'test-tube',
  'zap',
  'refresh-cw',
  'search',
  'scroll-text',
  'database',
  'server',
  'container',
  'cloud',
  'globe',
  'folder',
  'file-text',
  'package',
  'hammer',
  'save',
  'copy',
  'clipboard',
  'undo',
  'redo',
  'eye',
  'panel-left',
  'columns-2',
  'message-square',
  'bot',
  'upload',
  'download',
  'lock',
  'monitor',
];
const SUGGESTED_SET = new Set<GlyphName>(SUGGESTED);

/** All of them, the favourites first. Put together when they are first asked for. */
let all: GlyphName[] | null = null;

/** Glyph names that match the query, favourites first when there is no query. */
function matchGlyphs(query: string): GlyphName[] {
  const q = searchable(query);
  if (!q) return (all ??= [...SUGGESTED, ...GLYPH_NAMES.filter((g) => !SUGGESTED_SET.has(g))]);
  const starts: GlyphName[] = [];
  const contains: GlyphName[] = [];
  for (const g of GLYPH_NAMES) {
    const s = searchable(g);
    if (s.startsWith(q)) starts.push(g);
    else if (s.includes(q)) contains.push(g);
  }
  return [...starts, ...contains];
}

/** "git-pull-request" -> "git pull request", for screen readers. */
function spokenName(glyph: GlyphName): string {
  return glyph.replace(/-/g, ' ');
}

export function GlyphPickerSheet({
  visible,
  onClose,
  onPick,
  selected,
}: {
  visible: boolean;
  onClose: () => void;
  onPick: (name: GlyphName) => void;
  /** The key's saved symbol name, which may come from an older icon set. */
  selected?: string;
}) {
  const chosen = selected === undefined ? undefined : resolveGlyph(selected);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (visible) setQuery('');
  }, [visible]);

  const pick = useCallback(
    (name: GlyphName) => {
      haptics.tick();
      onPick(name);
      onClose();
    },
    [onPick, onClose],
  );

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Choose a symbol"
      subtitle={`${GLYPH_NAMES.length} symbols`}
      tall
      noScroll
      maxWidth={760}
    >
      <View style={{ flex: 1, gap: 14 }}>
        <View style={{ flexDirection: 'row' }}>
          <SearchField value={query} onChange={setQuery} placeholder="Search symbols, like git or play" />
        </View>
        <Later hold={<View style={{ flex: 1 }} />}>
          <GlyphGrid query={query} chosen={chosen} onPick={pick} />
        </Later>
        {query ? null : (
          <Text variant="caption" tone="faint">
            Coding favourites come first. Search to find any of the others.
          </Text>
        )}
      </View>
    </Sheet>
  );
}

function GlyphGrid({ query, chosen, onPick }: { query: string; chosen?: GlyphName; onPick: (name: GlyphName) => void }) {
  const [width, setWidth] = useState(0);
  const glyphs = useMemo(() => matchGlyphs(query), [query]);
  const columns = Math.max(1, Math.floor((width + GAP) / (TILE + GAP)));
  const tileW = (width - GAP * (columns - 1)) / columns;
  const tile = useCallback(
    ({ item }: ListRenderItemInfo<GlyphName>) => <GlyphTile name={item} width={tileW} on={item === chosen} onPick={onPick} />,
    [tileW, chosen, onPick],
  );
  return (
    <>
      {glyphs.length === 0 ? <Notice title={`No symbols match “${query}”`} detail="Try a simpler word, such as file, arrow or terminal." /> : null}
      <Animated.View entering={arriving(FadeIn.duration(SHORT))} style={{ flex: 1 }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {width > 0 ? (
          <SheetList
            key={columns}
            data={glyphs}
            numColumns={columns}
            keyExtractor={(g) => g}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            initialNumToRender={6}
            maxToRenderPerBatch={4}
            windowSize={7}
            columnWrapperStyle={columns > 1 ? { gap: GAP } : undefined}
            contentContainerStyle={{ gap: GAP, paddingBottom: 12 }}
            getItemLayout={(_, i) => ({ length: TILE + GAP, offset: (TILE + GAP) * i, index: i })}
            accessibilityLabel="Symbols"
            renderItem={tile}
          />
        ) : null}
      </Animated.View>
    </>
  );
}

const GlyphTile = memo(function GlyphTile({ name, width, on, onPick }: { name: GlyphName; width: number; on: boolean; onPick: (name: GlyphName) => void }) {
  const cw = useColorway();
  const tone = on ? { fill: cw.tint, line: cw.lineStrong, ink: cw.text } : { fill: cw.card, line: cw.line, ink: cw.text };
  return (
    <PressPlate
      tone={tone}
      onPress={() => onPick(name)}
      accessibilityRole="radio"
      accessibilityState={{ selected: on }}
      accessibilityLabel={spokenName(name)}
      style={{ width, height: TILE }}
      contentStyle={{ alignItems: 'center', justifyContent: 'center' }}
    >
      <Glyph name={name} size={22} color={tone.ink} />
    </PressPlate>
  );
});

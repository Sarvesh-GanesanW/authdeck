/**
 * A page that fills the window of the computer deck before there are any keys: pairing, damaged
 * storage. Words and buttons on one half, a piece of land on the other; in a narrow window the
 * drawing stands above the words.
 */
import type { ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Art, type Pose } from '../../ui/art';
import { DottedPaper, LINE } from '../../ui/paper';
import { Text } from '../../ui/Text';
import { useColorway, useScreen } from '../../ui/theme';
import { useWindowBar } from '../../ui/WindowBar';
import { BrandMark } from '../pair/ComputerTile';

/** From this window width on the page has two halves. */
const TWO_HALVES = 820;
/** A line of text longer than this is hard to read. */
const TEXT_WIDTH = 420;

export function DeckPage({ art, title, children, actions }: { art: Pose; title: string; children: ReactNode; actions?: ReactNode }) {
  const cw = useColorway();
  const { width, height } = useScreen();
  const insets = useSafeAreaInsets();
  const named = useWindowBar();
  const halves = width >= TWO_HALVES;
  const pad = halves ? 40 : width < 480 ? 20 : 32;
  return (
    <View style={{ flex: 1, flexDirection: 'row', backgroundColor: cw.page }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          flexGrow: 1,
          paddingTop: insets.top + (halves ? 28 : 20),
          paddingBottom: insets.bottom + 28,
          paddingHorizontal: pad,
        }}
      >
        {named ? null : <BrandMark large={false} />}
        <View style={{ flexGrow: 1, justifyContent: 'center', paddingVertical: 24 }}>
          <View style={{ width: '100%', maxWidth: TEXT_WIDTH, alignSelf: 'center', gap: 14 }}>
            {/* A low window has no room for a drawing. */}
            {!halves && height >= 520 ? (
              <View style={{ marginBottom: 10 }}>
                <Art name={art} size={188} />
              </View>
            ) : null}
            <Text variant="display" accessibilityRole="header">
              {title}
            </Text>
            {children}
            {actions ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 8 }}>{actions}</View> : null}
          </View>
        </View>
      </ScrollView>
      {halves ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', borderLeftWidth: LINE, borderLeftColor: cw.line }}>
          <DottedPaper />
          <Art name={art} size={Math.round(Math.min(width * 0.32, height * 0.9, 620))} />
        </View>
      ) : null}
    </View>
  );
}

/** The licences of what the app is made with: one long page of text. */
import type { ListRenderItemInfo } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import licences from '../../legal/licences.json';
import { licenceParagraphs, type Paragraph } from '../../legal/paragraphs';
import { arriving, SHORT } from '../../theme/motion';
import { webProps } from '../../ui/keyboard';
import { Sheet, SheetList } from '../../ui/Sheet';
import { Later } from '../../ui/stands';
import { Text } from '../../ui/Text';

/** The keyboard reaches the page, so the arrow keys scroll it. */
const REACHABLE = webProps({ tabIndex: 0 });

let read: Paragraph[] | null = null;

export function LicencesSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  return (
    <Sheet visible={visible} onClose={onClose} title="Licences" maxWidth={720} tall noScroll>
      <Later>
        <Licences />
      </Later>
    </Sheet>
  );
}

const paragraph = ({ item }: ListRenderItemInfo<Paragraph>) =>
  item.heading ? (
    <Text variant="label" weight="medium" accessibilityRole="header" selectable style={{ marginTop: 14 }}>
      {item.text}
    </Text>
  ) : (
    <Text variant="caption" tone="dim" selectable>
      {item.text}
    </Text>
  );

function Licences() {
  // Read when the page is first opened, and kept.
  read ??= licenceParagraphs(licences.text);
  return (
    <Animated.View entering={arriving(FadeIn.duration(SHORT))} style={{ flex: 1 }}>
      <SheetList
        {...REACHABLE}
        data={read}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: 12, gap: 10 }}
        initialNumToRender={12}
        keyExtractor={(_, at) => String(at)}
        renderItem={paragraph}
      />
    </Animated.View>
  );
}

/** The licences of what the app is made with: one long page of text. */
import { FlatList } from 'react-native';

import licences from '../../legal/licences.json';
import { licenceParagraphs, type Paragraph } from '../../legal/paragraphs';
import { webProps } from '../../ui/keyboard';
import { Sheet } from '../../ui/Sheet';
import { Text } from '../../ui/Text';

/** The keyboard reaches the page, so the arrow keys scroll it. */
const REACHABLE = webProps({ tabIndex: 0 });

let read: Paragraph[] | null = null;

export function LicencesSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  // Read when the page is first opened, and kept while it slides away.
  if (visible) read ??= licenceParagraphs(licences.text);
  return (
    <Sheet visible={visible} onClose={onClose} title="Licences" maxWidth={720} tall noScroll>
      <FlatList
        {...REACHABLE}
        data={read ?? []}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: 12, gap: 10 }}
        initialNumToRender={24}
        keyExtractor={(_, at) => String(at)}
        renderItem={({ item }) =>
          item.heading ? (
            <Text variant="label" weight="medium" accessibilityRole="header" selectable style={{ marginTop: 14 }}>
              {item.text}
            </Text>
          ) : (
            <Text variant="caption" tone="dim" selectable>
              {item.text}
            </Text>
          )
        }
      />
    </Sheet>
  );
}

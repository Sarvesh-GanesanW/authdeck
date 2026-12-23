/**
 * What lies behind a sheet or a menu and closes it. In a browser it can't take the focus: a Modal gives
 * the focus to the first thing that takes it, and Enter would close what has just opened.
 */
import { Pressable, StyleSheet, View } from 'react-native';

import { ON_WEB, webProps } from './keyboard';

export function Backdrop({ color, label, onClose }: { color: string; label: string; onClose: () => void }) {
  const style = [StyleSheet.absoluteFill, { backgroundColor: color }];
  if (!ON_WEB) return <Pressable style={style} onPress={onClose} accessibilityLabel={label} />;
  const click = (e: MouseEvent) => {
    e.preventDefault();
    onClose();
  };
  return <View style={style} {...webProps({ onClick: click, onContextMenu: click })} />;
}

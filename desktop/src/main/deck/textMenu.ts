/**
 * The menu of the right mouse button in a text field of the deck. Everything else on the deck has the
 * page's own menus, which keep this one away.
 */
import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron';

export type TextMenuParams = Pick<ContextMenuParams, 'isEditable'> & { editFlags: Pick<ContextMenuParams['editFlags'], 'canCut' | 'canCopy' | 'canPaste' | 'canSelectAll'> };

/** Empty outside a field. The browser itself says what can be done: a passcode can't be cut or copied. */
export function textMenuItems({ isEditable, editFlags }: TextMenuParams, isMac: boolean): MenuItemConstructorOptions[] {
  if (!isEditable) return [];
  return [
    { role: 'cut', label: 'Cut', enabled: editFlags.canCut },
    { role: 'copy', label: 'Copy', enabled: editFlags.canCopy },
    { role: 'paste', label: 'Paste', enabled: editFlags.canPaste },
    { type: 'separator' },
    { role: 'selectAll', label: isMac ? 'Select All' : 'Select all', enabled: editFlags.canSelectAll },
  ];
}

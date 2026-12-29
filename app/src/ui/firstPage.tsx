/** The first page is there. A phone holds its start picture until then (firstPage.android.tsx, firstPage.ios.tsx); a window has none. */
export function FirstPage(): null {
  return null;
}

/** Whether this device needs long to put a full page together. Only among the phones with Android there are such. */
export function drawsSlowly(): boolean {
  return false;
}

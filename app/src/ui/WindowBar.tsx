/** Only the computer deck has a window with a row of its own at the top: WindowBar.web.tsx. */
import type { ReactNode } from 'react';

export const useWindowBar = () => false;

export function WindowBar({ children }: { children: ReactNode }) {
  return children;
}

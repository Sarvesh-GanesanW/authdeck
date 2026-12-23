/**
 * How a transfer's numbers read, in the agent window and in `authdeck send`: sizes and speeds in
 * decimal units, as Finder and Explorer show them. No imports, so the desktop's tests load it as is.
 */
const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
const STEP = 1000;

/** "812 B", "4.2 MB", "1.07 GB": three significant digits at most. */
export function formatBytes(bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= STEP && unit < UNITS.length - 1) {
    value /= STEP;
    unit++;
  }
  if (unit === 0) return `${Math.round(value)} B`;
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${UNITS[unit]}`;
}

/** "48.2 MB/s". */
export function formatRate(bytesPerSecond: number): string {
  return `${formatBytes(bytesPerSecond)}/s`;
}

/** "0:42 left", "12 min left", "1 h 5 min left"; null while the speed is unknown. */
export function timeLeftWords(bytesLeft: number, bytesPerSecond: number): string | null {
  if (bytesPerSecond <= 0) return null;
  const seconds = Math.ceil(Math.max(0, bytesLeft) / bytesPerSecond);
  if (seconds < 600) return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} left`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min left`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
}

/** Whole percent done, never 100 until every byte is there. */
export function percentDone(bytesDone: number, bytesTotal: number): number {
  if (bytesTotal <= 0) return 100;
  if (bytesDone >= bytesTotal) return 100;
  return Math.min(99, Math.floor((bytesDone / bytesTotal) * 100));
}

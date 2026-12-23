/**
 * Wraps `ask` (a question in a native dialog) so that a call while one is still open joins the
 * pending answer instead of opening another dialog: a page that calls in a loop gets one dialog.
 */
export function sharedWhileOpen<T>(ask: () => Promise<T>): () => Promise<T> {
  let open: Promise<T> | null = null;
  return () => {
    open ??= ask().finally(() => {
      open = null;
    });
    return open;
  };
}

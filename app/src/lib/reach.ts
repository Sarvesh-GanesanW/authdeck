/**
 * Where a finger is looked for. An iPhone asks the view around something first whether the finger is within the
 * place that view was laid out at. What a transform has carried out of there looks right and answers no touch,
 * until something around it is laid out anew.
 */

/** How much further that view has to reach for something that is drawn `away` dp below it, or above it when negative. */
export function reachOf(away: number): { top: number; bottom: number } | undefined {
  return away === 0 ? undefined : { top: Math.max(0, -away), bottom: Math.max(0, away) };
}

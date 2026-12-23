/** Where an arrow key goes from here. Pure. */
export type Arrow = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';
export const isArrow = (key: string): key is Arrow => /^Arrow(Left|Right|Up|Down)$/.test(key);

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Which of `boxes` lies next in the direction of the arrow, seen from `from`; -1 at the edge. */
export function nextInDirection(from: Box, boxes: readonly Box[], arrow: Arrow): number {
  const mid = (b: Box) => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 });
  const at = mid(from);
  const sideways = arrow === 'ArrowLeft' || arrow === 'ArrowRight';
  const sign = arrow === 'ArrowLeft' || arrow === 'ArrowUp' ? -1 : 1;
  let best = -1;
  let least = Infinity;
  boxes.forEach((box, i) => {
    const to = mid(box);
    const ahead = (sideways ? to.x - at.x : to.y - at.y) * sign;
    if (ahead < 2) return;
    // One in the same row or column wins over a nearer one that lies askew.
    const score = ahead + Math.abs(sideways ? to.y - at.y : to.x - at.x) * 4;
    if (score < least) {
      least = score;
      best = i;
    }
  });
  return best;
}

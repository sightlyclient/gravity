/**
 * Directional focus choice for controller and remote navigation. Pure geometry, so the same rules
 * apply to any grid, list or toolbar without knowing what the boxes are.
 */

/** An axis-aligned rectangle in one coordinate space (viewport pixels in practice). */
export interface Box { left: number; top: number; right: number; bottom: number }
export type Dir = 'up' | 'down' | 'left' | 'right';

const centre = (b: Box) => ({ x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 });

/** Distance between two intervals on one axis; 0 when they overlap. */
const gap = (a1: number, a2: number, b1: number, b2: number) => Math.max(0, b1 - a2, a1 - b2);

/**
 * Index of the candidate that best continues from `current` in direction `dir`, or -1 when none
 * lies that way. Only candidates whose centre is strictly ahead count. Among those the score is
 * the gap along the direction, plus three times the gap across it, plus a little for how far off
 * the centre line they sit. So the item straight below wins over a nearer diagonal one.
 */
export function nextInDirection(current: Box, candidates: Box[], dir: Dir): number {
  const c = centre(current);
  const vertical = dir === 'up' || dir === 'down';
  let best = -1;
  let bestScore = Infinity;
  candidates.forEach((box, i) => {
    const o = centre(box);
    const ahead = dir === 'down' ? o.y > c.y : dir === 'up' ? o.y < c.y : dir === 'right' ? o.x > c.x : o.x < c.x;
    if (!ahead) return;
    const along = vertical ? gap(current.top, current.bottom, box.top, box.bottom) : gap(current.left, current.right, box.left, box.right);
    const across = vertical ? gap(current.left, current.right, box.left, box.right) : gap(current.top, current.bottom, box.top, box.bottom);
    const offAxis = vertical ? Math.abs(o.x - c.x) : Math.abs(o.y - c.y);
    const score = along + 3 * across + 0.1 * offAxis;
    if (score < bestScore) { bestScore = score; best = i; }
  });
  return best;
}

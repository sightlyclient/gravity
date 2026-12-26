/** Pure helpers for touch and pen input, used by the video stage, the readers and the Now Playing artwork. */

/** Sideways distance (px) a swipe must travel before it counts. */
export const SWIPE_MIN_PX = 60;

/** Pen counts as touch: both are finger-sized pointers without hover. */
export function isTouchInput(pointerType: string): boolean {
  return pointerType === 'touch' || pointerType === 'pen';
}

/**
 * Direction of a one-finger swipe from its total movement, or null when it is too short or too
 * diagonal to count. 'left' means the finger moved left.
 */
export function swipeDirection(dx: number, dy: number): 'left' | 'right' | null {
  if (Math.abs(dx) <= SWIPE_MIN_PX || Math.abs(dx) <= 1.5 * Math.abs(dy)) return null;
  return dx < 0 ? 'left' : 'right';
}

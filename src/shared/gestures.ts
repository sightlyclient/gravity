/**
 * Touch gestures for the video stage, as a pure state machine. The caller feeds pointer events with
 * timestamps in milliseconds, calls tick() when nextDeadline() says so, and acts on the events returned.
 *
 * One finger: a tap (reported once the double-tap window passes, or as the second and later taps of a
 * quick run in the same zone), a long press (hold), or a drag. A drag locks to horizontal (scrub) or
 * vertical (volume on the right half, brightness on the left) on the first move past slop.
 * Two fingers: a pinch, reported once. Nothing else fires until every finger has lifted.
 */

export type GestureEvent =
  | { type: 'tap' }
  | { type: 'doubleTap'; zone: 'left' | 'middle' | 'right'; count: number }
  | { type: 'scrub'; seconds: number }
  | { type: 'scrubEnd'; seconds: number }
  | { type: 'volume'; delta: number }
  | { type: 'dim'; delta: number }
  | { type: 'holdStart' }
  | { type: 'holdEnd' }
  | { type: 'pinch'; direction: 'in' | 'out' }
  | { type: 'cancel' };

/** Movement (px) a touch may make before it counts as a drag. */
export const SLOP_PX = 12;
/** Longest touch that still counts as a tap. */
export const MAX_TAP_MS = 350;
/** How long after a tap a second tap still makes a double tap. */
export const DOUBLE_TAP_MS = 300;
/** How long a still finger must rest before it becomes a hold. */
export const HOLD_MS = 500;
const PINCH_OUT = 1.25;
const PINCH_IN = 0.8;

/** Seconds covered by a full-width swipe: a fifth of the length, clamped to 60..600 s, and never more than the whole video. */
export function scrubSpan(duration: number): number {
  const d = Number.isFinite(duration) && duration > 0 ? duration : 0;
  return Math.min(d, Math.min(600, Math.max(60, d * 0.2)));
}

type Zone = 'left' | 'middle' | 'right';
type Mode = 'idle' | 'press' | 'scrub' | 'volume' | 'dim' | 'hold' | 'multi';
interface Pt { x: number; y: number }
/** A completed tap. `taps` counts the quick run it belongs to: 1 is a lone tap still waiting for its window to close. */
interface Tap { zone: Zone; up: number; taps: number }

const dist = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y);

/** Left, middle or right third of the surface. */
function zoneOf(x: number, width: number): Zone {
  if (!(width > 0)) return 'middle';
  const f = x / width;
  return f < 1 / 3 ? 'left' : f >= 2 / 3 ? 'right' : 'middle';
}

export class GestureRecognizer {
  private readonly size: () => { width: number; height: number };
  private readonly duration: () => number;
  private readonly pts = new Map<number, Pt>();
  /** Mode of the one-finger gesture in progress (or 'multi' once a second finger has landed). */
  private mode: Mode = 'idle';
  private x0 = 0;
  private y0 = 0;
  private t0 = 0;
  private zone0: Zone = 'middle';
  private lastY = 0;
  private scrubbed = 0;
  private pinch: { a: number; b: number; base: number; done: boolean } | null = null;
  /** A finished tap that the next touch may extend into a double tap. */
  private tap: Tap | null = null;
  /** The tap that the touch in progress is extending, when it started inside the window in the same zone. */
  private chainFrom: Tap | null = null;

  constructor(size: () => { width: number; height: number }, duration: () => number) {
    this.size = size;
    this.duration = duration;
  }

  down(id: number, x: number, y: number, t: number): GestureEvent[] {
    const out = this.advance(t);
    if (this.pts.has(id)) return out;
    if (this.pts.size === 0) {
      this.startPress(x, y, t, out);
    } else if (this.mode !== 'multi') {
      // A second finger turns the gesture into a pinch: a scrub is abandoned, a hold ends.
      if (this.mode === 'scrub') out.push({ type: 'cancel' });
      else if (this.mode === 'hold') out.push({ type: 'holdEnd' });
      this.tap = null;
      this.chainFrom = null;
      this.mode = 'multi';
    }
    this.pts.set(id, { x, y });
    if (this.pts.size === 2 && !this.pinch?.done) {
      const [[ia, pa], [ib, pb]] = [...this.pts];
      this.pinch = { a: ia, b: ib, base: dist(pa, pb), done: false };
    }
    return out;
  }

  move(id: number, x: number, y: number, t: number): GestureEvent[] {
    const out = this.advance(t);
    if (this.pts.has(id)) out.push(...this.track(id, x, y));
    return out;
  }

  up(id: number, x: number, y: number, t: number): GestureEvent[] {
    const out = this.advance(t);
    if (!this.pts.has(id)) return out;
    if (this.mode === 'multi') {
      this.pts.delete(id);
      if (this.pts.size === 0) this.reset();
      return out;
    }
    // The last finger lifts. Its final position counts before the gesture is judged.
    out.push(...this.track(id, x, y));
    if (this.mode === 'press' && t - this.t0 <= MAX_TAP_MS) {
      out.push(...this.finishTap(t));
    } else {
      if (this.mode === 'scrub') out.push({ type: 'scrubEnd', seconds: this.scrubbed });
      else if (this.mode === 'hold') out.push({ type: 'holdEnd' });
      this.tap = null;
    }
    this.pts.delete(id);
    this.reset();
    return out;
  }

  /** The OS took the touch away (pointercancel). Abandons it without a tap; an earlier lone tap still stands. */
  cancel(id: number): GestureEvent[] {
    if (!this.pts.has(id)) return [];
    const out: GestureEvent[] = [];
    if (this.mode === 'scrub') out.push({ type: 'cancel' });
    else if (this.mode === 'hold') out.push({ type: 'holdEnd' });
    this.pts.delete(id);
    if (this.pts.size === 0) this.reset();
    return out;
  }

  /** Fires whatever is due at `t`: the hold once its time is up, and a lone tap once the double-tap window has passed. */
  tick(t: number): GestureEvent[] {
    return this.advance(t);
  }

  /** When tick() next has something to do, or null when nothing is pending. */
  nextDeadline(): number | null {
    const due: number[] = [];
    if (this.mode === 'press') due.push(this.t0 + HOLD_MS);
    if (this.tap?.taps === 1 && !this.chainFrom) due.push(this.tap.up + DOUBLE_TAP_MS);
    return due.length ? Math.min(...due) : null;
  }

  private advance(t: number): GestureEvent[] {
    const out: GestureEvent[] = [];
    if (this.mode === 'press' && t - this.t0 >= HOLD_MS) {
      this.mode = 'hold';
      out.push({ type: 'holdStart' });
    }
    if (this.tap?.taps === 1 && !this.chainFrom && t - this.tap.up >= DOUBLE_TAP_MS) {
      out.push({ type: 'tap' });
      this.tap = null;
    }
    return out;
  }

  private startPress(x: number, y: number, t: number, out: GestureEvent[]): void {
    const zone = zoneOf(x, this.size().width);
    const tap = this.tap;
    const chained = tap !== null && zone === tap.zone && t - tap.up < DOUBLE_TAP_MS;
    if (tap && !chained) {
      // The window closed, or the touch landed in another zone: an earlier lone tap stands alone.
      if (tap.taps === 1) out.push({ type: 'tap' });
      this.tap = null;
    }
    this.chainFrom = chained ? tap : null;
    this.mode = 'press';
    this.x0 = x;
    this.y0 = y;
    this.t0 = t;
    this.lastY = y;
    this.zone0 = zone;
    this.scrubbed = 0;
  }

  private track(id: number, x: number, y: number): GestureEvent[] {
    const p = this.pts.get(id);
    if (!p) return [];
    p.x = x;
    p.y = y;
    switch (this.mode) {
      case 'multi': return this.checkPinch();
      case 'press': return this.lock(x, y);
      case 'scrub': return this.scrubTo(x);
      case 'volume':
      case 'dim': return this.vertical(y);
      default: return [];   // A hold ignores movement; the finger has nothing else to do.
    }
  }

  /** The first move past slop decides what the drag is. */
  private lock(x: number, y: number): GestureEvent[] {
    if (Math.hypot(x - this.x0, y - this.y0) <= SLOP_PX) return [];
    // A drag is never a tap, so any pending chain is dropped.
    this.tap = null;
    if (Math.abs(x - this.x0) >= Math.abs(y - this.y0)) {
      this.mode = 'scrub';
      return this.scrubTo(x);
    }
    this.mode = this.x0 < this.size().width / 2 ? 'dim' : 'volume';
    this.lastY = this.y0;
    return this.vertical(y);
  }

  private scrubTo(x: number): GestureEvent[] {
    const { width } = this.size();
    const seconds = width > 0 ? ((x - this.x0) / width) * scrubSpan(this.duration()) : 0;
    if (seconds === this.scrubbed) return [];
    this.scrubbed = seconds;
    return [{ type: 'scrub', seconds }];
  }

  private vertical(y: number): GestureEvent[] {
    const { height } = this.size();
    const prev = this.lastY;
    this.lastY = y;
    if (!(height > 0)) return [];
    const delta = -(y - prev) / (height * 0.8);
    if (delta === 0) return [];
    const event: GestureEvent = this.mode === 'dim' ? { type: 'dim', delta } : { type: 'volume', delta };
    return [event];
  }

  private checkPinch(): GestureEvent[] {
    const pinch = this.pinch;
    if (!pinch || pinch.done) return [];
    const a = this.pts.get(pinch.a);
    const b = this.pts.get(pinch.b);
    if (!a || !b) return [];
    const ratio = dist(a, b) / Math.max(pinch.base, 1);
    if (ratio > PINCH_OUT) { pinch.done = true; return [{ type: 'pinch', direction: 'out' }]; }
    if (ratio < PINCH_IN) { pinch.done = true; return [{ type: 'pinch', direction: 'in' }]; }
    return [];
  }

  private finishTap(t: number): GestureEvent[] {
    const from = this.chainFrom;
    this.chainFrom = null;
    if (from) {
      this.tap = { zone: this.zone0, up: t, taps: from.taps + 1 };
      return [{ type: 'doubleTap', zone: this.zone0, count: from.taps }];
    }
    this.tap = { zone: this.zone0, up: t, taps: 1 };
    return [];
  }

  private reset(): void {
    this.mode = 'idle';
    this.pinch = null;
    this.chainFrom = null;
    this.scrubbed = 0;
  }
}

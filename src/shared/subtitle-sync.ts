/**
 * Timing maths for the subtitle tools. A cue written at `s` seconds is shown at `s * rate + delay`:
 * `delay` shifts everything, `rate` fixes drift (subtitles made for a different frame rate).
 */
import type { Cue } from './subtitles';

export const DELAY_LIMIT = 3600;
export const RATE_MIN = 0.5;
export const RATE_MAX = 2;

export const clampDelay = (d: number): number => (Number.isFinite(d) ? Math.round(Math.min(DELAY_LIMIT, Math.max(-DELAY_LIMIT, d)) * 100) / 100 || 0 : 0);
export const clampRate = (r: number): number => (Number.isFinite(r) && r > 0 ? Math.round(Math.min(RATE_MAX, Math.max(RATE_MIN, r)) * 100_000) / 100_000 : 1);

/** Frame-rate drift fixes: "subtitles made for X fps, the video runs at Y fps" scales timestamps by X / Y. */
export const RATE_PRESETS: { value: number; label: string }[] = [
  { value: 1, label: 'No change' },
  ...([[25, 23.976], [23.976, 25], [25, 24], [24, 25], [24, 23.976], [23.976, 24]] as const).map(([from, to]) => ({
    value: clampRate(from / to),
    label: `Made for ${from} fps, video is ${to}`
  }))
];

/** Where in the subtitle file playback time `t` falls. */
export const subtitleTimeAt = (t: number, delay: number, rate: number): number => (t - delay) / rate;

/**
 * "Sync by ear": the delay that makes the next (dir 1) or previous (dir -1) line start at time `t`.
 * Returns null when there is no such line.
 */
export function delayForLine(cues: Cue[], t: number, delay: number, rate: number, dir: 1 | -1): number | null {
  const now = subtitleTimeAt(t, delay, rate);
  const EPS = 0.05;
  let hit: Cue | undefined;
  if (dir > 0) hit = cues.find((c) => c.start > now + EPS);
  else for (const c of cues) { if (c.start < now - EPS) hit = c; else break; }
  return hit ? clampDelay(t - hit.start * rate) : null;
}

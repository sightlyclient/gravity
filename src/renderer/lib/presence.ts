/**
 * Tells the main process what is playing, for Discord Rich Presence. It only watches the player stores
 * and reports when something visible on a profile would change: the item, play/pause, speed or a seek.
 * The main process decides whether any of it is shared.
 */
import type { PresenceReport } from '@shared/presence';
import { invoke, quiet } from '../api';
import { isCasting, useCast } from '../state/cast';
import { useVideoPlayer, videoEngine } from './video-engine';
import { musicEngine, useMusic } from './music-engine';

/** Further than this from where playback should have got to counts as a seek. */
const SEEK_SEC = 3;

/** `undefined` = in between (a video still opening): keep showing what was there. */
export function currentPlayback(): PresenceReport | null | undefined {
  const cast = useCast.getState().status;
  if (isCasting(cast) && cast.mediaId != null) {
    return { mediaId: cast.mediaId, source: 'video', playing: cast.state === 'playing', positionSec: cast.positionSec, durationSec: cast.durationSec, speed: 1 };
  }
  const v = useVideoPlayer.getState();
  if (v.open) {
    if (v.phase === 'error') return null;
    // While opening, seeking or buffering neither the position nor "paused" means anything yet.
    if (v.phase !== 'ready' || !v.item || v.buffering) return undefined;
    return { mediaId: v.item.id, source: 'video', playing: v.playing, positionSec: videoEngine.currentTime, durationSec: v.duration, speed: v.speed };
  }
  const m = useMusic.getState();
  const track = m.queue[m.index];
  if (!track || musicEngine.stopped) return null;
  // Between tracks the engine reports "not playing" while loading; that isn't a pause.
  if (m.loading && !m.playing) return undefined;
  return { mediaId: track.id, source: 'music', playing: m.playing, positionSec: musicEngine.currentTime, durationSec: m.duration, speed: 1 };
}

export function worthReporting(last: PresenceReport | null, next: PresenceReport | null, elapsedSec: number): boolean {
  if (!last || !next) return last !== next;
  if (last.mediaId !== next.mediaId || last.source !== next.source || last.playing !== next.playing || last.speed !== next.speed) return true;
  if (Math.abs(last.durationSec - next.durationSec) > 1) return true;
  const expected = last.positionSec + (last.playing ? elapsedSec * last.speed : 0);
  return Math.abs(next.positionSec - expected) > SEEK_SEC;
}

export function installPresence(): () => void {
  // Undefined until the first report, so a reloaded window also clears what the previous one left behind.
  let last: PresenceReport | null | undefined;
  let lastAt = 0;
  const check = () => {
    const next = currentPlayback();
    if (next === undefined) return;
    const now = performance.now();
    if (last !== undefined && !worthReporting(last, next, (now - lastAt) / 1000)) return;
    last = next;
    lastAt = now;
    quiet(invoke('presence:report', next));
  };
  const offs = [useVideoPlayer.subscribe(check), useMusic.subscribe(check), useCast.subscribe(check)];
  check();
  return () => offs.forEach((off) => off());
}

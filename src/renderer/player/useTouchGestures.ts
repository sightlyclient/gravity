import { useEffect, useRef, useState, type RefObject } from 'react';
import { GestureRecognizer, type GestureEvent } from '@shared/gestures';
import { isTouchInput } from '@shared/touch';
import { dispatchAction } from '../lib/hotkeys';
import { useVideoPlayer, videoEngine } from '../lib/video-engine';
import { useScrub } from '../state/scrub';
import { useSettings } from '../state/settings';
import '../styles/touch.css';

/** Darkest the brightness gesture goes. */
const DIM_MAX = 0.85;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Touch and pen gestures on the video stage, driven by GestureRecognizer (shared/gestures.ts).
 * Mouse input never reaches it. Returns the brightness overlay level: 0 for none, up to 0.85.
 */
export function useTouchGestures(stage: RefObject<HTMLDivElement | null>): number {
  const [dim, setDim] = useState(0);
  const dimRef = useRef(0);
  // A new item starts with the picture at full brightness and no gesture in progress.
  const itemId = useVideoPlayer((s) => s.item?.id);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const setDimTo = (v: number) => { dimRef.current = v; setDim(v); };
    const rec = new GestureRecognizer(
      () => { const r = el.getBoundingClientRect(); return { width: r.width, height: r.height }; },
      () => useVideoPlayer.getState().duration
    );
    const active = new Set<number>();   // touch pointers currently down
    let pressVisible = true;            // whether the controls were showing when this touch began
    let pressTime = 0;                  // video time when this touch began, the origin of a scrub
    let holdRate: number | null = null; // playback rate to restore when a 2x hold ends
    let timer: ReturnType<typeof setTimeout> | undefined;

    const endHold = () => {
      if (holdRate === null) return;
      videoEngine.video.playbackRate = holdRate;
      holdRate = null;
    };

    const zoomFallback = (mode: 'fit' | 'fill') => {
      useVideoPlayer.setState({ aspect: mode });
      videoEngine.osd(mode === 'fill' ? 'Fill' : 'Fit');
    };

    const apply = (events: GestureEvent[]) => {
      for (const e of events) {
        const v = useVideoPlayer.getState();
        switch (e.type) {
          case 'tap':
            if (pressVisible) useVideoPlayer.setState({ controlsVisible: false });
            else videoEngine.showControls();
            break;
          case 'doubleTap': {
            const skip = useSettings.getState().settings.playback;
            if (e.zone === 'left') v.seekBy(-skip.skipBackSec);
            else if (e.zone === 'right') v.seekBy(skip.skipForwardSec);
            else if (e.count === 1) v.toggle();
            break;
          }
          case 'scrub':
            useScrub.getState().preview(clamp(pressTime + e.seconds, 0, v.duration || Infinity), pressTime);
            break;
          case 'scrubEnd':
            useScrub.getState().commit((t) => videoEngine.seek(t));
            break;
          case 'cancel':
            useScrub.getState().cancel();
            break;
          case 'volume':
            v.setVolume(useSettings.getState().settings.audio.volume + e.delta);
            break;
          case 'dim': {
            const next = clamp(dimRef.current - e.delta, 0, DIM_MAX);
            setDimTo(next);
            videoEngine.osd(`Brightness ${Math.round((1 - next) * 100)}%`);
            break;
          }
          case 'holdStart':
            // Only the rate changes: setSpeed would persist it.
            if (holdRate === null) { holdRate = videoEngine.video.playbackRate; videoEngine.video.playbackRate = 2; }
            videoEngine.osd('2× ▶▶');
            break;
          case 'holdEnd':
            endHold();
            break;
          case 'pinch':
            if (e.direction === 'out') { if (!dispatchAction('video.zoomIn')) zoomFallback('fill'); }
            else if (!dispatchAction('video.zoomOut')) zoomFallback('fit');
            break;
        }
      }
    };

    // Fires the recognizer's pending work (a hold, a lone tap) when its deadline comes.
    const arm = () => {
      clearTimeout(timer);
      timer = undefined;
      const due = rec.nextDeadline();
      if (due === null) return;
      timer = setTimeout(() => { timer = undefined; feed(rec.tick(performance.now())); }, Math.max(0, due - performance.now()));
    };
    function feed(events: GestureEvent[]) {
      apply(events);
      arm();
    }

    const local = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    const onDown = (e: PointerEvent) => {
      if (!isTouchInput(e.pointerType) || !useSettings.getState().settings.input.touch) return;
      const idle = active.size === 0;
      const p = local(e);
      // down() can emit the tap of the previous touch, so those events are applied before this touch is recorded.
      apply(rec.down(e.pointerId, p.x, p.y, performance.now()));
      active.add(e.pointerId);
      if (idle) {
        pressVisible = useVideoPlayer.getState().controlsVisible;
        pressTime = videoEngine.currentTime;
      }
      try { el.setPointerCapture(e.pointerId); } catch { /* not capturable: the gesture still ends on lift */ }
      arm();
    };
    const onMove = (e: PointerEvent) => {
      if (!active.has(e.pointerId)) return;
      const p = local(e);
      feed(rec.move(e.pointerId, p.x, p.y, performance.now()));
    };
    const onUp = (e: PointerEvent) => {
      if (!active.delete(e.pointerId)) return;
      const p = local(e);
      feed(rec.up(e.pointerId, p.x, p.y, performance.now()));
    };
    const onCancel = (e: PointerEvent) => {
      if (!active.delete(e.pointerId)) return;
      feed(rec.cancel(e.pointerId));
    };

    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onCancel);
    el.addEventListener('lostpointercapture', onCancel);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onCancel);
      el.removeEventListener('lostpointercapture', onCancel);
      clearTimeout(timer);
      // Abandon whatever is in progress: a scrub is dropped, a 2x hold is undone.
      for (const id of active) apply(rec.cancel(id));
      active.clear();
      endHold();
      useScrub.getState().cancel();
      setDimTo(0);
    };
  }, [stage, itemId]);

  return dim;
}

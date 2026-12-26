/**
 * How the picture is presented: zoom/pan (per title), filters and pitch (saved settings).
 * Zoom/pan lives here rather than in the video engine so any input — keys, mouse, wheel,
 * touch or a controller — can drive it through one small store.
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import { clampView, NEUTRAL_VIEW, PICTURE_LOOKS, stepVolume, zoomAt, type View } from '@shared/tuning';
import { useSettings } from '../state/settings';
import { toast } from '../state/ui';
import { VideoShader } from './video-fx';
import { useVideoPlayer, videoEngine } from './video-engine';

interface ViewState extends View {
  panelOpen: boolean;
  /** Zoom by a factor around a point given as a fraction from the centre of the player. */
  zoomBy: (factor: number, x?: number, y?: number) => void;
  setZoom: (zoom: number) => void;
  panBy: (dx: number, dy: number) => void;
  reset: () => void;
  togglePanel: (open?: boolean) => void;
}

const pick = (v: View): View => ({ zoom: v.zoom, panX: v.panX, panY: v.panY });

export const useVideoView = create<ViewState>((set, get) => {
  const apply = (next: View) => {
    const changed = next.zoom !== get().zoom;
    set(next);
    if (changed) videoEngine.osd(`Zoom ${Math.round(next.zoom * 100)}%`);
  };
  return {
    ...NEUTRAL_VIEW,
    panelOpen: false,
    zoomBy: (factor, x = 0, y = 0) => apply(zoomAt(pick(get()), factor, x, y)),
    setZoom: (zoom) => apply(clampView({ ...pick(get()), zoom })),
    panBy: (dx, dy) => set(clampView({ zoom: get().zoom, panX: get().panX + dx, panY: get().panY + dy })),
    reset: () => apply(NEUTRAL_VIEW),
    togglePanel: (open) => set((s) => ({ panelOpen: open ?? !s.panelOpen }))
  };
});

// A new title, or closing the player, starts from the untouched framing.
useVideoPlayer.subscribe((s, prev) => {
  if (s.item?.id !== prev.item?.id) useVideoView.setState(NEUTRAL_VIEW);
  if (!s.open && prev.open) useVideoView.setState({ panelOpen: false });
});

export const videoShader = new VideoShader(videoEngine.video);
videoShader.onUnavailable = () => toast('error', 'Video filters aren’t available on this graphics driver.');
videoEngine.frameSource = () => {
  if (!videoShader.active) return videoEngine.video;
  videoShader.draw(); // WebGL only guarantees the pixels until the next composite
  return videoShader.canvas;
};

/** A volume key press in the video player, running on into the boost past 100 %. */
export function nudgeVolume(delta: number): void {
  const { settings, update } = useSettings.getState();
  const next = stepVolume(settings.audio.volume, settings.audio.boost, delta);
  update({ audio: { ...next, muted: false } });
  videoEngine.osd(`Volume ${Math.round((next.volume >= 1 ? next.boost : next.volume) * 100)}%`);
}

export function cyclePictureLook(): void {
  const { settings, update } = useSettings.getState();
  const current = JSON.stringify(settings.playback.picture);
  const i = PICTURE_LOOKS.findIndex((l) => JSON.stringify(l.picture) === current);
  const next = PICTURE_LOOKS[(i + 1) % PICTURE_LOOKS.length]!;
  update({ playback: { picture: { ...next.picture } } });
  videoEngine.osd(`Picture: ${next.name}`);
}

/**
 * Mouse framing: ctrl+wheel (and a trackpad pinch) zooms at the pointer, dragging pans a zoomed
 * picture. Bound to the <video> element itself, and only for a mouse, so touch gestures on the
 * stage are left to their own handlers.
 */
function bindMouseFraming(video: HTMLVideoElement): void {
  let drag: { x: number; y: number; moved: boolean } | null = null;
  let dragged = false;
  const box = () => video.parentElement!.getBoundingClientRect();

  video.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const r = box();
    useVideoView.getState().zoomBy(Math.exp(-e.deltaY / 300), (e.clientX - r.left) / r.width - 0.5, (e.clientY - r.top) / r.height - 0.5);
  }, { passive: false });
  video.addEventListener('pointerdown', (e) => {
    dragged = false;
    if (e.pointerType !== 'mouse' || e.button !== 0 || useVideoView.getState().zoom === 1) return;
    e.stopPropagation();
    drag = { x: e.clientX, y: e.clientY, moved: false };
    video.setPointerCapture(e.pointerId);
  });
  video.addEventListener('pointermove', (e) => {
    if (!drag) return;
    e.stopPropagation();
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    const r = box();
    useVideoView.getState().panBy(dx / r.width, dy / r.height);
    drag = { x: e.clientX, y: e.clientY, moved: true };
    video.style.cursor = 'grabbing';
  });
  const end = (e: PointerEvent) => {
    if (!drag) return;
    e.stopPropagation();
    dragged = drag.moved;
    drag = null;
    video.style.cursor = '';
  };
  video.addEventListener('pointerup', end);
  video.addEventListener('pointercancel', end);
  // Letting go after a drag must not count as a click (which would pause).
  video.addEventListener('click', (e) => { if (dragged) { dragged = false; e.stopPropagation(); } });
}
bindMouseFraming(videoEngine.video);

/**
 * Keep the <video> element and the filter canvas in step with the chosen framing and filters.
 * The floating windows always show the whole frame, whatever the full player's aspect mode is.
 */
export function useVideoPresentation(wholeFrame = false): void {
  const mode = useVideoPlayer((s) => s.aspect);
  const aspect = wholeFrame ? 'fit' : mode;
  const zoom = useVideoView((s) => s.zoom);
  const panX = useVideoView((s) => s.panX);
  const panY = useVideoView((s) => s.panY);
  const picture = useSettings((s) => s.settings.playback.picture);
  const preservePitch = useSettings((s) => s.settings.playback.preservePitch);

  useEffect(() => {
    for (const el of [videoEngine.video, videoShader.canvas]) {
      el.style.objectFit = aspect === 'fit' ? 'contain' : aspect === 'fill' ? 'cover' : 'fill';
      el.style.transform = zoom === 1 ? '' : `translate(${panX * 100}%, ${panY * 100}%) scale(${zoom})`;
    }
  }, [aspect, zoom, panX, panY]);
  useEffect(() => { videoShader.set(picture); }, [picture]);
  useEffect(() => { videoEngine.video.preservesPitch = preservePitch; }, [preservePitch]);
}

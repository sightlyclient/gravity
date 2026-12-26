import { useEffect } from 'react';
import { chapterIndexAt, spriteFrame } from '@shared/chapters';
import { formatDuration } from '@shared/format';
import { useVideoPlayer } from '../lib/video-engine';
import { useScrub } from '../state/scrub';
import { useSettings } from '../state/settings';
import '../styles/scrub-preview.css';

/** Thumbnail scale in the compact layouts, the same as the compact seek bar's tip. */
const COMPACT_SCALE = 0.55;

/**
 * Card above the control bar that shows where a seek or scrub will land: the sprite frame, the chapter,
 * the time and how far it moves from where it started. Shown while scrubbing, and briefly after a seek.
 */
export function ScrubPreview({ compact = false }: { compact?: boolean }) {
  const t = useScrub((s) => s.t);
  const from = useScrub((s) => s.from);
  const itemId = useVideoPlayer((s) => s.item?.id);
  const sprite = useVideoPlayer((s) => s.sprite);
  const chapters = useVideoPlayer((s) => s.chapters);
  const duration = useVideoPlayer((s) => s.duration);
  const previews = useSettings((s) => s.settings.playback.seekPreview);

  // A scrub belongs to one item: changing the video or closing the player drops it.
  useEffect(() => () => useScrub.getState().cancel(), [itemId]);

  if (t == null) return null;
  const scale = compact ? COMPACT_SCALE : 1;
  const frame = previews && sprite && duration > 0 ? spriteFrame(sprite, t) : null;
  const ci = chapterIndexAt(chapters, t);
  const chapter = ci >= 0 ? chapters[ci]?.title : '';
  const delta = Math.round(t - from);
  const pct = duration > 0 ? Math.min(1, Math.max(0, t / duration)) : 0;
  const w = sprite ? sprite.thumbWidth * scale : 0;
  const h = sprite ? sprite.thumbHeight * scale : 0;

  return (
    <div className={`scrubpv ${compact ? 'scrubpv--compact' : ''}`} aria-hidden="true">
      {frame && sprite && (
        <div className="scrubpv__thumb" style={{ width: w, height: h, backgroundImage: `url(${frame.url})`, backgroundPosition: `${frame.x * scale}px ${frame.y * scale}px`, backgroundSize: `${sprite.cols * w}px ${sprite.rows * h}px` }} />
      )}
      {chapter && <div className="scrubpv__chapter">{chapter}</div>}
      <div className="scrubpv__time tabular">{formatDuration(t)}{delta !== 0 && `  ${delta > 0 ? '+' : '−'}${Math.abs(delta)} s`}</div>
      <div className="scrubpv__track"><div className="scrubpv__fill" style={{ transform: `scaleX(${pct})` }} /></div>
    </div>
  );
}

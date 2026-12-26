import { Check, FileUp, Search, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { RATE_MAX, RATE_MIN, RATE_PRESETS } from '@shared/subtitle-sync';
import { Button, IconButton } from '../components/ui';
import { fmtDelay, useVideoPlayer, videoEngine } from '../lib/video-engine';
import { useSettings } from '../state/settings';
import { Select } from '../views/settings/parts';
import { openSubtitleSearch } from './SubtitleSearch';
import { SubtitleStyleControls } from './SubtitleStyleControls';
import '../styles/subtitle-tools.css';

/** Whether the subtitle panel is showing. It only exists while the player is mounted. */
export const useSubtitlePanel = create<{ open: boolean }>(() => ({ open: false }));
export const openSubtitlePanel = () => useSubtitlePanel.setState({ open: true });
export const toggleSubtitlePanel = () => useSubtitlePanel.setState((s) => ({ open: !s.open }));
export const closeSubtitlePanel = () => useSubtitlePanel.setState({ open: false });

/**
 * Pins or releases the player's controls. While the panel is open they stay pinned wherever the
 * pointer goes, so moving from the control bar to the panel can't hide them.
 */
export function setControlsPinned(on: boolean): void {
  videoEngine.pinControls(on || useSubtitlePanel.getState().open);
}

const player = () => useVideoPlayer.getState();
const NUDGES: [step: number, label: string][] = [[-1, '−1 s'], [-0.1, '−0.1 s'], [0.1, '+0.1 s'], [1, '+1 s']];

/** Mounted by the player. The panel closes whenever the player does. */
export function SubtitlePanelHost() {
  const open = useSubtitlePanel((s) => s.open);
  useEffect(() => () => closeSubtitlePanel(), []);
  return open ? <SubtitlePanel /> : null;
}

/**
 * Track, timing and look of the subtitles, docked beside the picture rather than over it, so every
 * change shows on the real subtitles as you make it.
 */
function SubtitlePanel() {
  const ref = useRef<HTMLDivElement>(null);
  const tracks = useVideoPlayer((s) => s.subtitleTracks);
  const subtitleId = useVideoPlayer((s) => s.subtitleId);
  const delay = useVideoPlayer((s) => s.subtitleDelay);
  const rate = useVideoPlayer((s) => s.subtitleRate);
  const online = useSettings((s) => s.settings.metadata.openSubtitles && !!s.settings.metadata.openSubtitlesKey);
  // Image subtitles are drawn into the picture, so changing their timing or look would mean re-encoding.
  const bitmap = tracks.find((t) => t.id === subtitleId)?.format === 'bitmap';

  // Holds the controls up while the panel is open, and moves focus into it (returning it on close).
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    videoEngine.pinControls(true);
    ref.current?.focus({ preventScroll: true });
    return () => {
      videoEngine.pinControls(false);
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, []);

  // Escape closes the panel and nothing else. The player's own Escape is held back while the panel is open
  // (see useVideoHotkeys). Listening in the bubble phase lets anything above the panel that takes Escape in the
  // capture phase (the online search sheet, the chapter picker) stop it first, so one press closes one thing.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.subsearch')) return;
      e.preventDefault();
      closeSubtitlePanel();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const rateOptions = [...RATE_PRESETS];
  if (!RATE_PRESETS.some((p) => Math.abs(p.value - rate) < 1e-6)) rateOptions.push({ value: rate, label: `Custom (${(rate * 100).toFixed(1)}%)` });
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return (
    <div ref={ref} className="subpanel" role="dialog" aria-label="Subtitle tools" tabIndex={-1} onClick={stop} onDoubleClick={stop}>
      <div className="subpanel__head">
        <h2 className="subpanel__title">Subtitles</h2>
        <IconButton icon={X} label="Close subtitle tools" onClick={closeSubtitlePanel} size={15} />
      </div>

      <div className="subpanel__body">
        {bitmap && <p className="subpanel__note">Image subtitles are part of the picture, so their timing and style can’t be changed.</p>}

        <section className="subpanel__sec" aria-labelledby="sp-track">
          <h3 id="sp-track" className="t-caps">Track</h3>
          <div className="subpanel__tracks" role="radiogroup" aria-labelledby="sp-track">
            <TrackOption label="Off" selected={subtitleId == null} onPick={() => player().setSubtitle(null)} />
            {tracks.map((t) => (
              <TrackOption key={t.id} label={`${t.label}${t.source === 'external' ? ' (file)' : ''}`} selected={t.id === subtitleId} onPick={() => player().setSubtitle(t.id)} />
            ))}
          </div>
          {tracks.length === 0 && <p className="t-footnote secondary">This video has no subtitles yet.</p>}
          <div className="subpanel__row">
            <Button size="sm" icon={FileUp} onClick={() => void player().loadSubtitleFile()}>Load file…</Button>
            {online && <Button size="sm" icon={Search} onClick={openSubtitleSearch}>Find online…</Button>}
          </div>
        </section>

        <section className="subpanel__sec" aria-labelledby="sp-timing">
          <h3 id="sp-timing" className="t-caps">Timing</h3>
          <fieldset className="subpanel__fs" disabled={bitmap}>
            <div className="subpanel__value-row">
              <output className="subpanel__value tabular" aria-live="polite">{fmtDelay(delay)}</output>
              <Button size="sm" variant="plain" onClick={() => player().setSubtitleDelay(0)}>Reset</Button>
            </div>
            <p className="t-footnote secondary">Positive delay shows subtitles later.</p>
            <div className="subpanel__nudge">
              {NUDGES.map(([step, label]) => <Button key={label} size="sm" onClick={() => player().setSubtitleDelay(player().subtitleDelay + step)}>{label}</Button>)}
            </div>
            <div className="subpanel__sync">
              <Button size="sm" disabled={subtitleId == null} onClick={() => player().syncSubtitleLine(1)}>Next line is now</Button>
              <Button size="sm" disabled={subtitleId == null} onClick={() => player().syncSubtitleLine(-1)}>Previous line is now</Button>
            </div>
            <p className="t-footnote secondary">Press when you hear the line.</p>
            <div className="subpanel__field subpanel__field--stack">
              <span className="subpanel__label">Frame-rate fix</span>
              <Select label="Frame-rate fix" value={rate} options={rateOptions} onChange={(r) => player().setSubtitleRate(r)} />
            </div>
            <div className="subpanel__field">
              <span className="subpanel__label">Subtitle speed</span>
              <div className="stepper" role="group" aria-label="Subtitle speed">
                <button type="button" className="stepper__btn" aria-label="Slower by 0.1%" disabled={rate <= RATE_MIN} onClick={() => player().setSubtitleRate(player().subtitleRate - 0.001)}>−</button>
                <span className="stepper__val tabular">{(rate * 100).toFixed(1)}%</span>
                <button type="button" className="stepper__btn" aria-label="Faster by 0.1%" disabled={rate >= RATE_MAX} onClick={() => player().setSubtitleRate(player().subtitleRate + 0.001)}>+</button>
              </div>
            </div>
          </fieldset>
        </section>

        <section className="subpanel__sec" aria-labelledby="sp-look">
          <h3 id="sp-look" className="t-caps">Appearance</h3>
          <fieldset className="subpanel__fs" disabled={bitmap}>
            <div className="subpanel__box">
              <SubtitleStyleControls />
            </div>
          </fieldset>
        </section>
      </div>
    </div>
  );
}

function TrackOption({ label, selected, onPick }: { label: string; selected: boolean; onPick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={selected} className={`subpanel__track ${selected ? 'is-on' : ''}`} onClick={onPick}>
      <Check size={14} strokeWidth={2.4} aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}

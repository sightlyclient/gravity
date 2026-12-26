import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isNeutralPicture, NEUTRAL_PICTURE, PICTURE_DIALS, PICTURE_LOOKS, ZOOM_MAX, type Picture } from '@shared/tuning';
import { IconButton, Slider, Switch } from '../components/ui';
import { useVideoPlayer, videoEngine, type AspectMode } from '../lib/video-engine';
import { useVideoView } from '../lib/video-view';
import { Equalizer } from '../music/Equalizer';
import { useSettings } from '../state/settings';

const ASPECTS: { value: AspectMode; label: string }[] = [{ value: 'fit', label: 'Fit' }, { value: 'fill', label: 'Fill' }, { value: 'stretch', label: 'Stretch' }];

const show = (key: keyof Picture, v: number) => (key === 'hue' ? `${Math.round(v)}°` : `${Math.round(v * 100)}`);

function PictureTab() {
  const picture = useSettings((s) => s.settings.playback.picture);
  const preservePitch = useSettings((s) => s.settings.playback.preservePitch);
  const update = useSettings((s) => s.update);
  const zoom = useVideoView((s) => s.zoom);
  const setZoom = useVideoView((s) => s.setZoom);
  const reset = useVideoView((s) => s.reset);
  const aspect = useVideoPlayer((s) => s.aspect);
  const pip = useVideoPlayer((s) => s.pip);
  const current = JSON.stringify(picture);

  return (
    <>
      <div className="tune-chips" role="group" aria-label="Picture looks">
        {PICTURE_LOOKS.map((l) => (
          <button key={l.name} type="button" className={`tune-chip ${JSON.stringify(l.picture) === current ? 'is-on' : ''}`} onClick={() => update({ playback: { picture: { ...l.picture } } })}>{l.name}</button>
        ))}
      </div>
      <div>
        {PICTURE_DIALS.map((d) => (
          <div key={d.key} className="tune-row" onDoubleClick={() => update({ playback: { picture: { [d.key]: d.neutral } } })}>
            <span className="tune-row__label">{d.label}</span>
            <Slider label={d.label} value={picture[d.key]} min={d.min} max={d.max} step={d.step} onChange={(v) => update({ playback: { picture: { [d.key]: v } } })} format={(v) => show(d.key, v)} />
            <span className="tune-row__val tabular">{show(d.key, picture[d.key])}</span>
          </div>
        ))}
      </div>
      <button type="button" className="tune-chip tune-chip--wide" disabled={isNeutralPicture(picture)} onClick={() => update({ playback: { picture: { ...NEUTRAL_PICTURE } } })}>Reset picture</button>

      <h3 className="t-caps">Framing</h3>
      <div className="tune-row">
        <span className="tune-row__label">Zoom</span>
        <Slider label="Zoom" value={Math.round(zoom * 100)} min={100} max={ZOOM_MAX * 100} step={5} onChange={(v) => setZoom(v / 100)} format={(v) => `${v}%`} />
        <span className="tune-row__val tabular">{Math.round(zoom * 100)}%</span>
      </div>
      <div className="tune-chips">
        {ASPECTS.map((a) => <button key={a.value} type="button" className={`tune-chip ${aspect === a.value ? 'is-on' : ''}`} aria-pressed={aspect === a.value} onClick={() => useVideoPlayer.setState({ aspect: a.value })}>{a.label}</button>)}
        <button type="button" className="tune-chip" disabled={zoom === 1} onClick={reset}>Reset zoom</button>
      </div>
      <p className="tune-hint">Drag the picture to pan when zoomed, or use Ctrl + arrow keys. Ctrl + scroll zooms.</p>

      <h3 className="t-caps">Speed</h3>
      <label className="tune-switch"><Switch label="Keep voices natural at other speeds" checked={preservePitch} onChange={(v) => update({ playback: { preservePitch: v } })} /><span>Keep voices natural at other speeds</span></label>
      {pip && !isNeutralPicture(picture) && <p className="tune-hint">Picture filters and zoom don’t show in the Picture in Picture window.</p>}
    </>
  );
}

/** Picture and sound tuning, in a side panel over the video so changes can be judged live. */
export function TuningPanel() {
  const close = useVideoView((s) => s.togglePanel);
  const [tab, setTab] = useState<'picture' | 'sound'>('picture');
  // Don't leave the cursor and controls pinned if the panel is closed from under the pointer.
  useEffect(() => () => videoEngine.pinControls(false), []);

  return (
    <aside className="tune-panel" role="dialog" aria-label="Picture and sound" onMouseEnter={() => videoEngine.pinControls(true)} onMouseLeave={() => videoEngine.pinControls(false)}>
      <header className="tune-panel__head">
        <div className="tune-chips" role="tablist">
          {(['picture', 'sound'] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} className={`tune-chip ${tab === t ? 'is-on' : ''}`} onClick={() => setTab(t)}>{t === 'picture' ? 'Picture' : 'Sound'}</button>
          ))}
        </div>
        <IconButton icon={X} label="Close panel" onClick={() => close(false)} className="ctl" />
      </header>
      <div className="tune-panel__body">{tab === 'picture' ? <PictureTab /> : <Equalizer />}</div>
    </aside>
  );
}

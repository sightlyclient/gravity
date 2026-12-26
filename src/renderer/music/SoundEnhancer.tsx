import { RotateCcw } from 'lucide-react';
import { BOOST_MAX, ENHANCER_DIALS, ENHANCER_PRESETS, NEUTRAL_ENHANCER, type Enhancer } from '@shared/tuning';
import { Button, Slider, Switch } from '../components/ui';
import { useSettings } from '../state/settings';

const same = (a: Enhancer, b: Enhancer) => ENHANCER_DIALS.every((d) => Math.abs(a[d.key] - b[d.key]) < 0.001);

/** Volume boost and the one-knob sound effects, shown wherever the equaliser is. */
export function SoundEnhancer() {
  const enhancer = useSettings((s) => s.settings.audio.enhancer);
  const boost = useSettings((s) => s.settings.audio.boost);
  const update = useSettings((s) => s.update);
  const set = (patch: Partial<Enhancer>) => update({ audio: { enhancer: { ...enhancer, ...patch } } });
  const preset = ENHANCER_PRESETS.find((p) => same(p.values, enhancer))?.name;

  return (
    <div className="enh">
      <div className="tune-row">
        <span className="tune-row__label">Volume boost</span>
        <Slider label="Volume boost" value={Math.round(boost * 100)} min={100} max={BOOST_MAX * 100} step={5} onChange={(v) => update({ audio: { boost: v / 100 } })} format={(v) => `${v}%`} />
        <span className="tune-row__val tabular">{Math.round(boost * 100)}%</span>
      </div>

      <div className="enh__head">
        <label className="enh__enable"><Switch checked={enhancer.enabled} onChange={(v) => set({ enabled: v })} label="Sound enhancer" /><span className="t-headline">Enhancer</span></label>
        <Button size="sm" icon={RotateCcw} onClick={() => update({ audio: { enhancer: { ...NEUTRAL_ENHANCER }, boost: 1 } })}>Reset</Button>
      </div>
      <div className="tune-chips" role="group" aria-label="Enhancer presets">
        {ENHANCER_PRESETS.map((p) => (
          <button key={p.name} type="button" className={`tune-chip ${enhancer.enabled && preset === p.name ? 'is-on' : ''}`} onClick={() => update({ audio: { enhancer: { ...p.values } } })}>{p.name}</button>
        ))}
      </div>
      <div className={enhancer.enabled ? '' : 'is-dim'}>
        {ENHANCER_DIALS.map((d) => (
          <div key={d.key} className="tune-row" title={d.hint}>
            <span className="tune-row__label">{d.label}</span>
            <Slider label={d.label} value={Math.round(enhancer[d.key] * 100)} min={0} max={100} step={5} onChange={(v) => set({ [d.key]: v / 100, enabled: true })} format={(v) => `${v}%`} />
            <span className="tune-row__val tabular">{Math.round(enhancer[d.key] * 100)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

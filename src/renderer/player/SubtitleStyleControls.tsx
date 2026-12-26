import type { CSSProperties } from 'react';
import { DEFAULT_SETTINGS, type Settings } from '@shared/settings';
import { Button, Switch } from '../components/ui';
import { useSettings } from '../state/settings';
import { Row, Select, SliderControl, useS } from '../views/settings/parts';
import '../styles/subtitle-tools.css';

export type SubtitleStyle = Settings['playback']['subtitleStyle'];

/** Font stacks for subtitles. The on-video layer and the settings preview both read them through subtitleCssVars. */
export const SUBTITLE_FONTS: Record<SubtitleStyle['font'], string> = {
  system: 'var(--font-sans)',
  serif: 'var(--font-serif)',
  mono: 'var(--font-mono)',
  rounded: "ui-rounded, 'SF Pro Rounded', 'Nunito', var(--font-sans)"
};

const FONT_OPTIONS: { value: SubtitleStyle['font']; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'serif', label: 'Serif' },
  { value: 'rounded', label: 'Rounded' },
  { value: 'mono', label: 'Monospaced' }
];

type Look = Pick<SubtitleStyle, 'color' | 'background' | 'outline' | 'outlineColor' | 'opacity' | 'bold'>;

/** One-click looks. A preset sets only the look (colour, background, outline, text opacity, bold), never size, font or position. */
const PRESETS: { label: string; look: Look }[] = [
  { label: 'Classic', look: { color: '#ffffff', background: 0.55, outline: true, outlineColor: '#000000', opacity: 1, bold: true } },
  { label: 'Cinema', look: { color: '#ffe27a', background: 0, outline: true, outlineColor: '#000000', opacity: 1, bold: true } },
  { label: 'High contrast', look: { color: '#ffffff', background: 1, outline: false, outlineColor: '#000000', opacity: 1, bold: true } },
  { label: 'Subtle', look: { color: '#ffffff', background: 0, outline: true, outlineColor: '#000000', opacity: 0.85, bold: false } }
];

const COLOURS: [hex: string, name: string][] = [['#ffffff', 'White'], ['#ffe27a', 'Yellow'], ['#9fe8ff', 'Cyan'], ['#b5ffb0', 'Green']];

/**
 * The custom properties that draw a subtitle. The on-video layer and the settings preview both take
 * them from here (the .subs and .subs__cue rules in player.css read them), so the two can't drift apart.
 */
export function subtitleCssVars(st: SubtitleStyle): CSSProperties {
  return {
    '--sub-scale': st.size,
    '--sub-color': st.color,
    '--sub-bg': `rgba(0,0,0,${st.background})`,
    '--sub-bottom': `${st.bottom}%`,
    '--sub-opacity': st.opacity,
    '--sub-weight': st.bold ? 700 : 400,
    '--sub-outline': st.outlineColor,
    '--sub-font': SUBTITLE_FONTS[st.font]
  } as CSSProperties;
}

/** Moves the subtitle size (by steps of 0.1) or distance from the bottom (by points) within the settings' limits, and returns the new value. */
export function nudgeSubtitleStyle(field: 'size' | 'bottom', step: number): number {
  const { settings, update } = useSettings.getState();
  const cur = settings.playback.subtitleStyle;
  const next = field === 'size'
    ? Math.min(3, Math.max(0.5, Math.round((cur.size + step) * 100) / 100))
    : Math.min(85, Math.max(0, Math.round(cur.bottom + step)));
  update({ playback: { subtitleStyle: field === 'size' ? { size: next } : { bottom: next } } });
  return next;
}

/** Everything about how subtitles look. Shared by the Playback settings and the player's Subtitle Tools panel. */
export function SubtitleStyleControls() {
  const { s, update } = useS();
  const st = s.playback.subtitleStyle;
  const set = (patch: Partial<SubtitleStyle>) => update({ playback: { subtitleStyle: patch } });

  return (
    <>
      <Row label="Preset" stack>
        <div className="sub-presets">
          {PRESETS.map((p) => <Button key={p.label} size="sm" onClick={() => set(p.look)}>{p.label}</Button>)}
        </div>
      </Row>
      <Row label="Size">
        <SliderControl label="Subtitle size" value={Math.round(st.size * 100)} min={50} max={300} step={5} onChange={(v) => set({ size: v / 100 })} format={(v) => `${v}%`} />
      </Row>
      <Row label="Colour">
        <div className="sub-colours">
          <div className="swatches swatches--sm" role="radiogroup" aria-label="Subtitle colour">
            {COLOURS.map(([c, name]) => (
              <button
                key={c} type="button" role="radio" aria-checked={st.color === c} aria-label={name} title={name}
                className={`swatch ${st.color === c ? 'is-on' : ''}`} style={{ background: c, '--ring': 'var(--accent)' } as CSSProperties}
                onClick={() => set({ color: c })}
              />
            ))}
          </div>
          <ColourInput label="Any subtitle colour" value={st.color} onChange={(c) => set({ color: c })} />
        </div>
      </Row>
      <Row label="Text opacity">
        <SliderControl label="Subtitle text opacity" value={Math.round(st.opacity * 100)} min={20} max={100} step={5} onChange={(v) => set({ opacity: v / 100 })} format={(v) => `${v}%`} />
      </Row>
      <Row label="Bold">
        <Switch label="Bold subtitles" checked={st.bold} onChange={(v) => set({ bold: v })} />
      </Row>
      <Row label="Background">
        <SliderControl label="Subtitle background" value={Math.round(st.background * 100)} min={0} max={100} step={5} onChange={(v) => set({ background: v / 100 })} format={(v) => `${v}%`} />
      </Row>
      <Row label="Outline">
        <Switch label="Subtitle outline" checked={st.outline} onChange={(v) => set({ outline: v })} />
      </Row>
      {st.outline && (
        <Row label="Outline colour">
          <ColourInput label="Subtitle outline colour" value={st.outlineColor} onChange={(c) => set({ outlineColor: c })} />
        </Row>
      )}
      <Row label="Font">
        <Select label="Subtitle font" value={st.font} options={FONT_OPTIONS} onChange={(f) => set({ font: f })} />
      </Row>
      <Row label="Position" hint="Distance from the bottom of the picture.">
        <SliderControl label="Subtitle distance from bottom" value={st.bottom} min={0} max={85} onChange={(v) => set({ bottom: v })} format={(v) => `${v}%`} />
      </Row>
      <Row label="Restore the default look">
        <Button size="sm" onClick={() => update({ playback: { subtitleStyle: structuredClone(DEFAULT_SETTINGS.playback.subtitleStyle) } })}>Reset appearance</Button>
      </Row>
    </>
  );
}

function ColourInput({ label, value, onChange }: { label: string; value: string; onChange: (hex: string) => void }) {
  return <input type="color" className="sub-colour-input" value={value} aria-label={label} title={label} onChange={(e) => onChange(e.target.value)} />;
}

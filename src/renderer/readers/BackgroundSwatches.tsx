import { READER_PRESETS } from '@shared/reader-bg';

/** Preset discs plus a custom colour, shared by the reader's panel and Settings. */
export function BackgroundSwatches({ value, onChange, className = '' }: { value: string; onChange: (v: string) => void; className?: string }) {
  const custom = value.startsWith('#') ? value : null;
  return (
    <div className={`swatches swatches--wrap ${className}`} role="group" aria-label="Reader background">
      {READER_PRESETS.map((p) => (
        <button key={p.id} type="button" aria-pressed={value === p.id} aria-label={p.label} title={p.label} className={`swatch ${value === p.id ? 'is-on' : ''}`} style={{ background: p.bg }} onClick={() => onChange(p.id)} />
      ))}
      <label className={`swatch swatch--custom ${custom ? 'is-on' : ''}`} title="Custom colour" style={custom ? { background: custom } : undefined}>
        <input type="color" aria-label="Custom background colour" value={custom ?? '#808080'} onChange={(e) => onChange(e.target.value)} />
      </label>
    </div>
  );
}

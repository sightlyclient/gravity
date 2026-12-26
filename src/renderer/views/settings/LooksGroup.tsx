import { RotateCcw, Shuffle } from 'lucide-react';
import { LOOKS, LOOK_KEYS, shuffleLook, type LookAppearance } from '@shared/looks';
import { ACCENTS, type Settings } from '@shared/settings';
import { Button } from '../../components/ui';
import { Group, Row, useS } from './parts';
import { THEMES } from './themes';

const FONT_PREVIEW: Record<Settings['appearance']['font'], string> = {
  system: '-apple-system, "Segoe UI", system-ui, sans-serif',
  rounded: '"Nunito Variable", ui-rounded, system-ui, sans-serif',
  serif: 'Georgia, "Iowan Old Style", serif',
  mono: 'ui-monospace, Consolas, monospace'
};
const CORNER_PX: Record<Settings['appearance']['corners'], number> = { sharp: 2, soft: 9, round: 16 };
const CLASSIC = LOOKS.find((l) => l.id === 'classic')!.appearance;

/** Looks: one click sets the theme, accent, corners, font, background, card hover and titles together. */
export function LooksGroup() {
  const { s, update } = useS();
  const a = s.appearance;
  const current = LOOKS.find((l) => LOOK_KEYS.every((k) => a[k] === l.appearance[k])) ?? null;
  const apply = (look: LookAppearance) => update({ appearance: look });

  return (
    <Group title="Looks" footer="A look sets the theme, accent, corners, font, background, card hover and titles together. Anything you change below afterwards is kept until you pick another look.">
      <div className="looks" role="radiogroup" aria-label="Looks">
        {LOOKS.map((l) => {
          const on = current?.id === l.id;
          const t = THEMES.find((x) => x.id === l.appearance.theme) ?? THEMES[0]!;
          const accent = ACCENTS[l.appearance.accent]?.light;
          return (
            <button key={l.id} type="button" role="radio" aria-checked={on} className={`look ${on ? 'is-on' : ''}`} onClick={() => apply(l.appearance)}>
              <span className="look__preview" aria-hidden="true" style={{ background: t.bg, color: t.text, fontFamily: FONT_PREVIEW[l.appearance.font] }}>
                <span className="look__card" style={{ background: t.side, borderRadius: CORNER_PX[l.appearance.corners] }}>
                  <i style={{ background: accent }} />
                  <span className="look__aa">Aa</span>
                </span>
              </span>
              <span className="look__label">{l.label}</span>
              <span className="look__hint t-footnote secondary">{l.hint}</span>
            </button>
          );
        })}
      </div>
      <Row label={<>Current look: <strong>{current?.label ?? 'Custom'}</strong></>}>
        <Button size="sm" icon={Shuffle} onClick={() => apply(shuffleLook())}>Surprise me with a look</Button>
        <Button size="sm" icon={RotateCcw} onClick={() => apply(CLASSIC)}>Reset look</Button>
      </Row>
    </Group>
  );
}

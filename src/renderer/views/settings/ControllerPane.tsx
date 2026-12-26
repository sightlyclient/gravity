import { RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { DEFAULT_PAD_MAP, PAD_BUTTONS, actionsFor, effectivePadMap, type PadButton, type PadContext } from '@shared/gamepad';
import { Button, Switch } from '../../components/ui';
import { actionLabel } from '../../lib/controller';
import { toast, useUi } from '../../state/ui';
import { Group, Row, Select, useS } from './parts';

const CONTEXTS: { ctx: PadContext; title: string; footer?: string }[] = [
  { ctx: 'player', title: 'While watching', footer: 'The left stick scrubs through the video; the right stick changes the volume.' },
  { ctx: 'browse', title: 'Browsing', footer: 'The right stick scrolls. The triggers scroll a page at a time.' },
  { ctx: 'reader', title: 'Reading' }
];

/** Names of the connected pads. The browser lists a pad only after a button has been pressed on it. */
const padNames = (): string[] => {
  const out: string[] = [];
  for (const g of navigator.getGamepads()) if (g?.connected) out.push(g.id.replace(/\s*\(.*\)\s*$/, '') || 'Controller');
  return out;
};

function useConnectedPads(): string[] {
  const [names, setNames] = useState(padNames);
  useEffect(() => {
    const sync = () => setNames(padNames());
    window.addEventListener('gamepadconnected', sync);
    window.addEventListener('gamepaddisconnected', sync);
    return () => {
      window.removeEventListener('gamepadconnected', sync);
      window.removeEventListener('gamepaddisconnected', sync);
    };
  }, []);
  return names;
}

export function ControllerPane() {
  const { s, update } = useS();
  const pads = useConnectedPads();
  const input = s.input;
  const map = effectivePadMap(input.gamepadMap);
  const setInput = (patch: Partial<typeof input>) => update({ input: patch });
  // The settings merge is per key, so a binding is one "context.button" entry in gamepadMap.
  const bind = (ctx: PadContext, btn: PadButton, id: string) => update({ input: { gamepadMap: { [`${ctx}.${btn}`]: id } } });

  const restore = async () => {
    if (!(await useUi.getState().confirm({ title: 'Restore controller buttons?', message: 'Every button goes back to its default action.', confirmLabel: 'Restore' }))) return;
    // Merging can't delete a key, so each overridden button is written back to its default action.
    const patch: Record<string, string> = {};
    for (const key of Object.keys(input.gamepadMap)) {
      const dot = key.indexOf('.');
      patch[key] = DEFAULT_PAD_MAP[key.slice(0, dot) as PadContext]?.[key.slice(dot + 1) as PadButton] ?? '';
    }
    if (Object.keys(patch).length) update({ input: { gamepadMap: patch } });
    toast('success', 'Controller buttons restored');
  };

  return (
    <>
      <Group title="Controller" footer="Turn the controller off to keep it out of the way of a game.">
        <Row label="Game controller" hint="Lets the controller navigate Gravity and control playback.">
          <Switch label="Game controller" checked={input.gamepad} onChange={(v) => setInput({ gamepad: v })} />
        </Row>
        <Row label="On-screen button hints" hint="A strip along the bottom that names what each button does.">
          <Switch label="On-screen button hints" checked={input.gamepadHints} onChange={(v) => setInput({ gamepadHints: v })} />
        </Row>
        <Row label="Connected">
          <span className="secondary">{pads.length ? pads.join(', ') : 'Press any button on your controller'}</span>
        </Row>
      </Group>

      <Group
        title="Touch"
        footer="Tap: show or hide the controls. Double-tap the sides: skip back or forward. Double-tap the middle: play or pause. Swipe sideways: scrub, with a preview. Swipe up or down on the right: volume; on the left: dim. Hold: 2× speed. Pinch: fit or fill."
      >
        <Row label="Touch gestures" hint="For touch screens and pen tablets.">
          <Switch label="Touch gestures" checked={input.touch} onChange={(v) => setInput({ touch: v })} />
        </Row>
      </Group>

      <Group title="TV remote" footer="Arrow keys move focus around the library, even while music plays. Enter selects, Back goes back, and the Menu key opens the options for the focused item.">
        <Row label="TV remote mode" hint="For remotes that send arrow keys.">
          <Switch label="TV remote mode" checked={input.remoteMode} onChange={(v) => setInput({ remoteMode: v })} />
        </Row>
      </Group>

      {CONTEXTS.map(({ ctx, title, footer }) => {
        const choices = actionsFor(ctx);
        return (
          <Group key={ctx} title={title} footer={footer}>
            {PAD_BUTTONS.map((b) => {
              const current = map[ctx][b.id] ?? '';
              const listed = current === '' || choices.some((c) => c.id === current);
              const options = [
                { value: '', label: 'Nothing' },
                ...(listed ? [] : [{ value: current, label: actionLabel(current) }]),
                ...choices.map((c) => ({ value: c.id, label: c.label }))
              ];
              return (
                <Row key={b.id} label={b.label}>
                  <Select label={`${title}: ${b.label}`} value={current} options={options} onChange={(v) => bind(ctx, b.id, v)} />
                </Row>
              );
            })}
          </Group>
        );
      })}

      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
        <Button size="sm" variant="plain" icon={RotateCcw} onClick={() => void restore()}>Restore Defaults</Button>
      </div>
    </>
  );
}

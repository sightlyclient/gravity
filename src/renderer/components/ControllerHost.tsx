import { useEffect, useMemo } from 'react';
import { PAD_BUTTONS, effectivePadMap, type PadButton } from '@shared/gamepad';
import type { Dir } from '@shared/spatial';
import { keyPreHandlers } from '../lib/hotkeys';
import { actionLabel, contextOnFocus, currentContext, goBack, startController, stepFocus, topOverlay, usePadUi } from '../lib/controller';
import { useMusic } from '../state/music';
import { useSettings } from '../state/settings';
import { useVideoPlayer } from '../lib/video-engine';
import '../styles/controller.css';

const ARROWS: Record<string, Dir> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
const HINT_BUTTONS: PadButton[] = ['a', 'b', 'x', 'y', 'menu'];
const BUTTON_TEXT = Object.fromEntries(PAD_BUTTONS.map((b) => [b.id, b.label])) as Record<PadButton, string>;

function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

/** TV remote keys, handled before the hotkeys. Returns true when the key was used. */
function onRemoteKey(e: KeyboardEvent): boolean {
  if (e.key === 'BrowserBack') { goBack(); return true; }
  // The Menu key keeps its native menu while typing (spell check, paste).
  if (e.key === 'ContextMenu' && !isTyping(e.target)) { contextOnFocus(); return true; }
  if (!useSettings.getState().settings.input.remoteMode || isTyping(e.target)) return false;
  const dir = ARROWS[e.key];
  if (dir && currentContext() === 'browse') {
    // An open context menu takes the arrows itself.
    if (topOverlay()?.kind === 'menu') return false;
    stepFocus(dir);
    return true;
  }
  // Enter with nothing focused plays or pauses; with an item focused it is left to that item.
  if (e.key === 'Enter' && currentContext() === 'player') {
    const active = document.activeElement;
    if (!active || active === document.body) { useVideoPlayer.getState().toggle(); return true; }
  }
  return false;
}

/** The strip of button names at the bottom (top-centre while watching), shown only while a pad is the input. */
function PadHints() {
  const enabled = useSettings((s) => s.settings.input.gamepadHints);
  const gamepadMap = useSettings((s) => s.settings.input.gamepadMap);
  const padInput = usePadUi((s) => s.padInput);
  const context = usePadUi((s) => s.context);
  const overlay = usePadUi((s) => s.overlay);
  const controlsShown = useVideoPlayer((s) => s.controlsVisible || !s.playing);
  const musicBar = useMusic((s) => s.queue.length > 0 && s.index >= 0);
  const map = useMemo(() => effectivePadMap(gamepadMap), [gamepadMap]);
  if (!enabled || !padInput || (context === 'player' && !controlsShown)) return null;

  const items: [string, string][] = overlay === 'menu'
    ? [['↑↓', 'Move'], ['A', 'Select'], ['B', 'Close']]
    : overlay === 'dialog'
      ? [['D-pad', 'Move'], ['A', 'Select'], ['B', 'Close']]
      : HINT_BUTTONS.flatMap((b) => {
        const id = map[context][b];
        return id ? [[BUTTON_TEXT[b], actionLabel(id)] as [string, string]] : [];
      });
  const cls = ['pad-hints', context === 'player' ? 'pad-hints--top' : '', musicBar && context !== 'player' ? 'pad-hints--music' : ''].filter(Boolean).join(' ');
  return (
    <div className={cls} aria-hidden="true">
      {items.map(([btn, text]) => (
        <span key={btn} className="pad-hints__item"><kbd className="pad-hints__btn">{btn}</kbd>{text}</span>
      ))}
    </div>
  );
}

/** Mounted once in the app: the game controller, the TV remote keys and the on-screen button hints. */
export function ControllerHost() {
  useEffect(() => startController(), []);
  useEffect(() => {
    keyPreHandlers.add(onRemoteKey);
    return () => { keyPreHandlers.delete(onRemoteKey); };
  }, []);
  return <PadHints />;
}

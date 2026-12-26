/**
 * Game controller model: button names on the W3C "standard" mapping, the default action for each
 * button in each UI context, and a reader that turns polled pad snapshots into press, repeat and
 * release events. Pure (no DOM), so the renderer and the unit tests share it.
 */
import { ACTIONS, type ActionDef } from './hotkeys';

export type PadButton = 'a' | 'b' | 'x' | 'y' | 'lb' | 'rb' | 'lt' | 'rt' | 'view' | 'menu' | 'ls' | 'rs' | 'up' | 'down' | 'left' | 'right';

/** `index` is the position in Gamepad.buttons under the W3C "standard" mapping. */
export const PAD_BUTTONS: { id: PadButton; index: number; label: string }[] = [
  { id: 'a', index: 0, label: 'A' },
  { id: 'b', index: 1, label: 'B' },
  { id: 'x', index: 2, label: 'X' },
  { id: 'y', index: 3, label: 'Y' },
  { id: 'lb', index: 4, label: 'LB' },
  { id: 'rb', index: 5, label: 'RB' },
  { id: 'lt', index: 6, label: 'LT' },
  { id: 'rt', index: 7, label: 'RT' },
  { id: 'view', index: 8, label: 'View' },
  { id: 'menu', index: 9, label: 'Menu' },
  { id: 'ls', index: 10, label: 'Left stick' },
  { id: 'rs', index: 11, label: 'Right stick' },
  { id: 'up', index: 12, label: 'D-pad up' },
  { id: 'down', index: 13, label: 'D-pad down' },
  { id: 'left', index: 14, label: 'D-pad left' },
  { id: 'right', index: 15, label: 'D-pad right' }
];

/** The UI situations a pad can be in. `player` = a video is open, `reader` = a comic or book is open, `browse` = everything else. */
export type PadContext = 'player' | 'browse' | 'reader';

/** Actions that only a controller can trigger (focus movement, scrubbing, the player menu). Other actions come from the keyboard registry. */
export const PAD_ONLY_ACTIONS: { id: string; label: string }[] = [
  { id: 'ui.select', label: 'Select' },
  { id: 'ui.back', label: 'Back / close' },
  { id: 'ui.up', label: 'Move up' },
  { id: 'ui.down', label: 'Move down' },
  { id: 'ui.left', label: 'Move left' },
  { id: 'ui.right', label: 'Move right' },
  { id: 'ui.context', label: 'Options menu' },
  { id: 'ui.playFocused', label: 'Play selected' },
  { id: 'ui.sectionPrev', label: 'Previous section' },
  { id: 'ui.sectionNext', label: 'Next section' },
  { id: 'ui.scrollUp', label: 'Scroll up' },
  { id: 'ui.scrollDown', label: 'Scroll down' },
  { id: 'pad.playerMenu', label: 'Player menu' },
  { id: 'pad.scrubBack', label: 'Scrub back (hold)' },
  { id: 'pad.scrubForward', label: 'Scrub forward (hold)' }
];

export type PadMap = Record<PadContext, Partial<Record<PadButton, string>>>;

export const DEFAULT_PAD_MAP: PadMap = {
  player: {
    a: 'media.playPause', b: 'ui.back', x: 'video.subtitles', y: 'video.skipSegment', lb: 'media.previous', rb: 'media.next',
    lt: 'pad.scrubBack', rt: 'pad.scrubForward', view: 'window.fullscreen', menu: 'pad.playerMenu', ls: 'video.audioNext', rs: 'video.aspect',
    left: 'media.seekBack', right: 'media.seekForward', up: 'media.volumeUp', down: 'media.volumeDown'
  },
  browse: {
    a: 'ui.select', b: 'ui.back', x: 'ui.playFocused', y: 'nav.search', lb: 'ui.sectionPrev', rb: 'ui.sectionNext',
    lt: 'ui.scrollUp', rt: 'ui.scrollDown', view: 'media.playPause', menu: 'ui.context', ls: 'app.palette', rs: 'music.nowPlaying',
    up: 'ui.up', down: 'ui.down', left: 'ui.left', right: 'ui.right'
  },
  reader: {
    a: 'reader.next', b: 'ui.back', x: 'reader.fit', y: 'reader.toc', lb: 'reader.prevChapter', rb: 'reader.nextChapter',
    lt: 'reader.zoomOut', rt: 'reader.zoomIn', view: 'window.fullscreen', menu: 'reader.settings', ls: 'reader.mode', rs: 'reader.zoomReset',
    up: 'reader.prevAlt', down: 'reader.nextAlt', left: 'reader.prev', right: 'reader.next'
  }
};

const CONTEXTS: PadContext[] = ['player', 'browse', 'reader'];
const BUTTON_IDS = new Set<string>(PAD_BUTTONS.map((b) => b.id));
const isContext = (s: string): s is PadContext => (CONTEXTS as string[]).includes(s);
const isButton = (s: string): s is PadButton => BUTTON_IDS.has(s);

/** The default map with the user's overrides applied. Override keys are `${context}.${button}`; a value of '' leaves that button unbound. Unknown keys are ignored. */
export function effectivePadMap(overrides: Record<string, string>): PadMap {
  const out: PadMap = { player: { ...DEFAULT_PAD_MAP.player }, browse: { ...DEFAULT_PAD_MAP.browse }, reader: { ...DEFAULT_PAD_MAP.reader } };
  for (const [key, action] of Object.entries(overrides)) {
    const dot = key.indexOf('.');
    if (dot < 0 || typeof action !== 'string') continue;
    const ctx = key.slice(0, dot);
    const btn = key.slice(dot + 1);
    if (!isContext(ctx) || !isButton(btn)) continue;
    if (action === '') delete out[ctx][btn];
    else out[ctx][btn] = action;
  }
  return out;
}

const PAD_CONTEXT_ACTIONS: Record<PadContext, string[]> = {
  player: ['ui.back', 'pad.playerMenu', 'pad.scrubBack', 'pad.scrubForward'],
  browse: ['ui.select', 'ui.back', 'ui.up', 'ui.down', 'ui.left', 'ui.right', 'ui.context', 'ui.playFocused', 'ui.sectionPrev', 'ui.sectionNext', 'ui.scrollUp', 'ui.scrollDown'],
  reader: ['ui.back', 'ui.scrollUp', 'ui.scrollDown']
};

const SCOPE_FILTER: Record<PadContext, (a: ActionDef) => boolean> = {
  player: (a) => a.scope === 'player' || a.scope === 'global',
  browse: (a) => a.scope === 'global' || a.scope === 'music' || a.id.startsWith('media.'),
  reader: (a) => a.scope === 'reader' || a.scope === 'global'
};

/** Choices for the controller settings dropdown in a context: the pad-only actions that suit it, then the keyboard actions whose scope fits. */
export function actionsFor(context: PadContext): { id: string; label: string }[] {
  const padIds = PAD_CONTEXT_ACTIONS[context];
  return [
    ...PAD_ONLY_ACTIONS.filter((a) => padIds.includes(a.id)),
    ...ACTIONS.filter(SCOPE_FILTER[context]).map((a) => ({ id: a.id, label: a.label }))
  ];
}

/** One poll of a Gamepad: `buttons` and `axes` as the browser reports them. */
export interface PadSnapshot { buttons: readonly { pressed: boolean; value: number }[]; axes: readonly number[] }
export interface PadEvent { type: 'press' | 'repeat' | 'release'; button: PadButton }
export interface PadReading { events: PadEvent[]; left: { x: number; y: number }; right: { x: number; y: number }; lt: number; rt: number; active: boolean }

const REPEAT_DELAY_MS = 400;
const REPEAT_MS = 110;
const TRIGGER_PRESS = 0.35;
const TRIGGER_RELEASE = 0.25;
const STICK_PRESS = 0.55;
const STICK_RELEASE = 0.35;

type DPad = 'up' | 'down' | 'left' | 'right';
const DPAD: DPad[] = ['up', 'down', 'left', 'right'];
const isDpad = (id: PadButton): id is DPad => id === 'up' || id === 'down' || id === 'left' || id === 'right';
const clamp01 = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/**
 * Turns successive snapshots into events. Repeats fire only for the d-pad: once 400 ms after a press,
 * then every 110 ms while held. Triggers count as pressed above 0.35 and released below 0.25.
 * After reset() the first read adopts whatever is already held without a press, so focus returning
 * with a button down cannot fire an action. Such a button still gets a release when let go.
 */
export class PadReader {
  private held: Partial<Record<PadButton, boolean>> = {};
  private repeatAt: Partial<Record<PadButton, number>> = {};
  private stick: Record<DPad, boolean> = { up: false, down: false, left: false, right: false };
  private primed = false;

  /** stickDpad: when true the left stick also produces up/down/left/right (press above 0.55, release below 0.35). */
  read(snap: PadSnapshot, nowMs: number, opts: { stickDpad?: boolean } = {}): PadReading {
    const silent = this.primed;
    this.primed = false;
    const button = (i: number): { pressed: boolean; value: number } | undefined => snap.buttons[i];
    const left = deadzone(snap.axes[0] ?? 0, snap.axes[1] ?? 0);
    const right = deadzone(snap.axes[2] ?? 0, snap.axes[3] ?? 0);
    const lt = clamp01(button(6)?.value);
    const rt = clamp01(button(7)?.value);

    // The stick's d-pad state is tracked even when it isn't used, so a context switch doesn't invent presses.
    const tilt: Record<DPad, number> = { up: -left.y, down: left.y, left: -left.x, right: left.x };
    for (const d of DPAD) {
      if (this.stick[d]) { if (tilt[d] < STICK_RELEASE) this.stick[d] = false; }
      else if (tilt[d] > STICK_PRESS) this.stick[d] = true;
    }

    const events: PadEvent[] = [];
    let anyHeld = false;
    for (const b of PAD_BUTTONS) {
      const id = b.id;
      let down: boolean;
      if (id === 'lt' || id === 'rt') {
        const v = id === 'lt' ? lt : rt;
        down = this.held[id] ? v >= TRIGGER_RELEASE : v > TRIGGER_PRESS;
      } else {
        down = button(b.index)?.pressed === true || (isDpad(id) && opts.stickDpad === true && this.stick[id]);
      }
      const was = this.held[id] === true;
      if (down && !was) {
        if (!silent) {
          events.push({ type: 'press', button: id });
          if (isDpad(id)) this.repeatAt[id] = nowMs + REPEAT_DELAY_MS;
        }
      } else if (!down && was) {
        events.push({ type: 'release', button: id });
        delete this.repeatAt[id];
      } else if (down && isDpad(id)) {
        const due = this.repeatAt[id];
        if (due !== undefined && nowMs >= due) {
          events.push({ type: 'repeat', button: id });
          // Catch up by one period at most: a long gap between reads must not burst out a run of repeats.
          this.repeatAt[id] = nowMs - due < REPEAT_MS ? due + REPEAT_MS : nowMs + REPEAT_MS;
        }
      }
      this.held[id] = down;
      if (down) anyHeld = true;
    }

    const active = anyHeld || left.x !== 0 || left.y !== 0 || right.x !== 0 || right.y !== 0;
    return { events, left, right, lt, rt, active };
  }

  /** Forget everything held, without release events. The next read adopts the current state silently. */
  reset(): void {
    this.held = {};
    this.repeatAt = {};
    this.stick = { up: false, down: false, left: false, right: false };
    this.primed = true;
  }
}

/** Radial dead zone for a stick. Anything within `dz` of centre reads as zero; the rest is rescaled to 0..1 and keeps its direction. */
export function deadzone(x: number, y: number, dz = 0.18): { x: number; y: number } {
  const mag = Math.hypot(x, y);
  if (!(mag > dz) || dz >= 1) return { x: 0, y: 0 };
  const k = Math.min(1, (mag - dz) / (1 - dz)) / mag;
  return { x: x * k, y: y * k };
}

/**
 * Seconds of video per real second for a held scrub input (`value` is -1..1). Gentle near the centre,
 * quicker towards the edge. Full deflection covers about 1/30 of the length per second, never less than 60x.
 */
export function scrubRate(value: number, duration: number): number {
  const v = Number.isNaN(value) ? 0 : Math.max(-1, Math.min(1, value));
  if (v === 0) return 0;
  const d = Number.isFinite(duration) ? duration : 0;
  const max = Math.max(60, d / 30);
  return Math.sign(v) * (5 + (max - 5) * v * v);
}

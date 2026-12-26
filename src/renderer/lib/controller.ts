/**
 * Game controller. Polls the first connected pad every frame and turns its presses into actions for the
 * current situation: the player, a reader, or the library. While an overlay is open the pad moves focus
 * inside it instead. Nothing happens while the window is unfocused or the setting is off, so a game can use the pad.
 */
import { create } from 'zustand';
import { ACTIONS } from '@shared/hotkeys';
import { PAD_BUTTONS, PAD_ONLY_ACTIONS, PadReader, effectivePadMap, scrubRate, type PadButton, type PadContext, type PadMap, type PadReading } from '@shared/gamepad';
import type { Dir } from '@shared/spatial';
import { useMusic } from '../state/music';
import { useReader } from '../state/reader';
import { navigate, sectionOf, useRouter } from '../state/router';
import { useScrub } from '../state/scrub';
import { useSettings } from '../state/settings';
import { toast, useUi, type MenuEntry } from '../state/ui';
import { useVideoPlayer, videoEngine } from './video-engine';
import { dispatchAction, hotkeyCapture } from './hotkeys';
import { SIDEBAR, type SidebarDef, type SidebarId } from './sidebar';
import { activate, contextAt, focusables, focusedIn, focusFirst, isShown, moveFocus, nudge, playFocused } from './focus-nav';

export type OverlayKind = 'menu' | 'dialog' | null;
interface PadUi { padInput: boolean; context: PadContext; overlay: OverlayKind }

/** What the on-screen hints need: whether the pad is the active input, and the current situation. */
export const usePadUi = create<PadUi>(() => ({ padInput: false, context: 'browse', overlay: null }));

function setPadUi(patch: Partial<PadUi>): void {
  const cur = usePadUi.getState();
  if ((Object.keys(patch) as (keyof PadUi)[]).some((k) => cur[k] !== patch[k])) usePadUi.setState(patch);
}

/** Dialogs that are not overlays: the up-next card, the reader itself, Now Playing (it has its own focus root) and reader settings. */
const NOT_OVERLAY = ['.upnext', '.reader-host', '.np', '.rset'];
const BUTTON_INDEX = Object.fromEntries(PAD_BUTTONS.map((b) => [b.id, b.index])) as Record<PadButton, number>;
const LABELS = new Map<string, string>([...PAD_ONLY_ACTIONS, ...ACTIONS].map((a) => [a.id, a.label]));
const SCROLL_PX_PER_S = 1400;
const VOLUME_STEP = 0.02;
const VOLUME_EVERY_MS = 100;
/** Triggers below this analogue value count as released for scrubbing. */
const TRIGGER_FLOOR = 0.1;

/** The label of an action, for the hints and the settings pane. */
export const actionLabel = (id: string): string => LABELS.get(id) ?? id;

export function currentContext(): PadContext {
  if (useVideoPlayer.getState().open) return 'player';
  if (useReader.getState().item) return 'reader';
  return 'browse';
}

const isRtl = () => useSettings.getState().settings.reader.direction === 'rtl';

/** A keydown as a key press would send it, with the app's own hotkeys kept out of it. */
function sendKey(key: string, target: EventTarget = document): void {
  const was = hotkeyCapture.active;
  hotkeyCapture.active = true;
  try {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  } finally {
    hotkeyCapture.active = was;
  }
}

export interface Overlay { el: HTMLElement; kind: 'menu' | 'dialog' }

/** The overlay that takes the pad: an open context menu, a sheet, or else the topmost dialog on screen. */
export function topOverlay(): Overlay | null {
  const ui = useUi.getState();
  if (ui.menu) {
    const el = document.querySelector<HTMLElement>('.menu');
    if (el) return { el, kind: 'menu' };
  }
  if (ui.sheet) {
    const el = document.querySelector<HTMLElement>('.sheet-backdrop');
    if (el) return { el, kind: 'dialog' };
  }
  const dialogs = [...document.querySelectorAll<HTMLElement>('[role=dialog],[role=alertdialog]')].filter((el) => !NOT_OVERLAY.some((s) => el.matches(s)) && isShown(el));
  const top = dialogs[dialogs.length - 1];
  return top ? { el: top, kind: 'dialog' } : null;
}

/** Where focus moves: the top overlay, else Now Playing, else the whole window. */
function focusRoot(): HTMLElement {
  return topOverlay()?.el ?? document.querySelector<HTMLElement>('.np') ?? document.body;
}

/** Escape closes the app's dialogs. One that ignores Escape (the profile import sheet) gets its Cancel button instead. */
function closeDialog(dlg: HTMLElement): void {
  const focused = document.activeElement;
  sendKey('Escape', focused instanceof HTMLElement && dlg.contains(focused) ? focused : dlg);
  // Checked a frame later: React has to unmount the dialog first, and a dialog that closed must not get a second click.
  requestAnimationFrame(() => {
    if (!dlg.isConnected || !isShown(dlg)) return;
    const cancel = [...dlg.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => !b.disabled && (/^(cancel|close|done|not now)$/i.test(b.textContent?.trim() ?? '') || b.getAttribute('aria-label') === 'Close')
    );
    cancel?.click();
  });
}

/** The stick scrub in progress: where it started (null when idle), where it has got to, and whether it waits for the stick to centre. */
const scrub = { start: null as number | null, target: 0, ignore: false };

function cancelScrub(): void {
  if (scrub.start === null) return;
  scrub.start = null;
  useScrub.getState().cancel();
}

function commitScrub(): void {
  scrub.start = null;
  useScrub.getState().commit((t) => videoEngine.seek(t));
}

/** Back / close. The pad's B button and the remote's Back key both come here. */
export function goBack(): void {
  const ui = useUi.getState();
  if (ui.menu) { ui.closeMenu(); return; }
  if (ui.sheet) {
    const sheet = ui.sheet;
    if (sheet.type === 'confirm') sheet.resolve(false);
    if (sheet.type === 'prompt') sheet.resolve(null);
    ui.closeSheet();
    return;
  }
  const dialog = topOverlay();
  if (dialog) { closeDialog(dialog.el); return; }
  const ctx = currentContext();
  if (ctx === 'player') {
    if (scrub.start !== null) { cancelScrub(); scrub.ignore = true; return; }
    const player = useVideoPlayer.getState();
    if (player.upNext) { player.cancelUpNext(); return; }
    dispatchAction('video.close');
    return;
  }
  if (ctx === 'reader') { dispatchAction('reader.close'); return; }
  if (useMusic.getState().nowPlayingOpen) { useMusic.getState().closeNowPlaying(); return; }
  dispatchAction('nav.back');
}

/** The focused item in the focus root. With nothing useful focused, the first item is focused instead and null is returned. */
function focusedOrFirst(): HTMLElement | null {
  const items = focusables(focusRoot());
  const cur = focusedIn(items);
  if (cur) return cur;
  focusFirst(items);
  return null;
}

/** A direction from the d-pad, the stick or an arrow key. Left and right first change a focused slider or select. */
export function stepFocus(dir: Dir): void {
  const root = focusRoot();
  const cur = document.activeElement;
  if ((dir === 'left' || dir === 'right') && cur instanceof HTMLElement && cur !== document.body && root.contains(cur) && nudge(cur, dir)) return;
  moveFocus(root, dir);
}

/** The options menu for the focused item (the remote's Menu key). */
export function contextOnFocus(): void {
  const cur = focusedOrFirst();
  if (cur) contextAt(cur);
}

/** Enter on the highlighted menu entry. The menu highlights nothing until an arrow is pressed, so one is pressed first when needed. */
function pressMenuItem(menu: HTMLElement): void {
  if (menu.querySelector('.menu__item.is-active')) { sendKey('Enter'); return; }
  sendKey('ArrowDown');
  requestAnimationFrame(() => { if (menu.isConnected && menu.querySelector('.menu__item.is-active')) sendKey('Enter'); });
}

function pressOverlay(btn: PadButton, top: Overlay): void {
  if (btn === 'b') { goBack(); return; }
  if (top.kind === 'menu') {
    if (btn === 'up') sendKey('ArrowUp');
    else if (btn === 'down') sendKey('ArrowDown');
    else if (btn === 'a') pressMenuItem(top.el);
    return;
  }
  if (btn === 'a') {
    const cur = focusedOrFirst();
    if (cur) activate(cur);
  } else if (btn === 'up' || btn === 'down' || btn === 'left' || btn === 'right') {
    stepFocus(btn);
  }
}

/** Previous or next sidebar destination, in the order the sidebar shows them, hidden ones skipped. */
function stepSection(dir: 1 | -1): void {
  const { sidebarOrder, sidebarHidden } = useSettings.getState().settings.appearance;
  const shown = sidebarOrder.filter((id) => !sidebarHidden.includes(id)).map((id) => SIDEBAR[id as SidebarId]).filter((d): d is SidebarDef => !!d);
  const list = [...shown.filter((d) => d.group === 'library'), ...shown.filter((d) => d.group === 'collections')];
  if (list.length === 0) return;
  const at = list.findIndex((d) => d.id === sectionOf(useRouter.getState().route));
  const from = at >= 0 ? at : dir > 0 ? -1 : list.length;
  navigate(list[(from + dir + list.length) % list.length]!.route);
}

/** Scrolls the content by about 70 % of a page. */
function scrollPage(dir: 1 | -1): void {
  const scroller = document.querySelector<HTMLElement>('.scroller');
  if (scroller) scroller.scrollBy({ top: dir * scroller.clientHeight * 0.7, behavior: 'smooth' });
}

/** The menu of player actions, opened from the pad's menu button. */
function openPlayerMenu(): void {
  const entry = (label: string, id: string): MenuEntry => ({ label, run: () => { dispatchAction(id); } });
  useUi.getState().openMenu(Math.round(window.innerWidth / 2), Math.round(window.innerHeight / 2), [
    entry('Play / Pause', 'media.playPause'),
    entry('Subtitles On / Off', 'video.subtitles'),
    entry('Next Subtitle Track', 'video.subtitleNext'),
    entry('Next Audio Track', 'video.audioNext'),
    entry('Faster', 'media.speedUp'),
    entry('Slower', 'media.speedDown'),
    entry('Normal Speed', 'media.speedReset'),
    entry('Previous Chapter', 'video.chapterPrev'),
    entry('Next Chapter', 'video.chapterNext'),
    entry('Skip Intro / Credits', 'video.skipSegment'),
    entry('Aspect', 'video.aspect'),
    entry('Picture in Picture', 'video.pip'),
    entry('Screenshot', 'video.screenshot'),
    entry('Playback Statistics', 'video.stats'),
    entry('Full Screen', 'window.fullscreen'),
    entry('Close Player', 'video.close')
  ]);
}

/** A press, or a d-pad repeat, of `btn` in the current situation. */
function press(btn: PadButton, ctx: PadContext, top: Overlay | null, map: PadMap): void {
  if (top) { pressOverlay(btn, top); return; }
  const player = useVideoPlayer.getState();
  if (ctx === 'player' && btn === 'a' && player.upNext) { player.playUpNext(); return; }
  let action = map[ctx][btn];
  if (!action) return;
  // Right-to-left reading: the page to the left is the next one, so the left and right buttons swap.
  if (ctx === 'reader' && (btn === 'left' || btn === 'right') && isRtl() && (action === 'reader.next' || action === 'reader.prev')) {
    action = action === 'reader.next' ? 'reader.prev' : 'reader.next';
  }
  switch (action) {
    case 'ui.back': goBack(); return;
    case 'ui.select': { const cur = focusedOrFirst(); if (cur) activate(cur); return; }
    case 'ui.playFocused': { const cur = focusedOrFirst(); if (cur) playFocused(cur); return; }
    case 'ui.context': contextOnFocus(); return;
    case 'ui.up': stepFocus('up'); return;
    case 'ui.down': stepFocus('down'); return;
    case 'ui.left': stepFocus('left'); return;
    case 'ui.right': stepFocus('right'); return;
    case 'ui.sectionPrev': stepSection(-1); return;
    case 'ui.sectionNext': stepSection(1); return;
    case 'ui.scrollUp': scrollPage(-1); return;
    case 'ui.scrollDown': scrollPage(1); return;
    case 'pad.playerMenu': openPlayerMenu(); return;
    case 'pad.scrubBack': case 'pad.scrubForward': return; // held inputs, followed every frame by the scrub
    default: dispatchAction(action);
  }
}

/** How far a button is held: triggers by their analogue value, other buttons fully. */
function level(reading: PadReading, pad: Gamepad, b: PadButton): number {
  if (b === 'lt') return reading.lt < TRIGGER_FLOOR ? 0 : reading.lt;
  if (b === 'rt') return reading.rt < TRIGGER_FLOOR ? 0 : reading.rt;
  return pad.buttons[BUTTON_INDEX[b]]?.pressed ? 1 : 0;
}

const boundTo = (map: Partial<Record<PadButton, string>>, action: string): PadButton[] => (Object.keys(map) as PadButton[]).filter((b) => map[b] === action);

/** The pad is the input: the hints and focus rings switch on (the CSS keys off data-input). */
function markPad(): void {
  if (usePadUi.getState().padInput) return;
  usePadUi.setState({ padInput: true });
  document.documentElement.dataset.input = 'pad';
}

/** The mouse, touch or keyboard is the input again. */
function markMouse(): void {
  if (!usePadUi.getState().padInput) return;
  usePadUi.setState({ padInput: false });
  delete document.documentElement.dataset.input;
}

/** Starts polling for a controller. Returns the cleanup that stops it. */
export function startController(): () => void {
  const reader = new PadReader();
  let raf = 0;
  let last: number | null = null;
  let volumeAcc = VOLUME_EVERY_MS;

  const pad = (): Gamepad | null => {
    for (const g of navigator.getGamepads()) if (g?.connected) return g;
    return null;
  };

  /** Left stick, or a held scrub button, moves a scrub. It is previewed while held and committed at centre. */
  const scrubStick = (v: number, duration: number, dt: number) => {
    if (scrub.ignore) { if (v === 0) scrub.ignore = false; return; }
    if (v === 0 || !(duration > 0)) { if (scrub.start !== null) commitScrub(); return; }
    if (scrub.start === null) { scrub.start = videoEngine.currentTime; scrub.target = scrub.start; }
    const from = scrub.start;
    scrub.target = Math.min(duration, Math.max(0, scrub.target + scrubRate(v, duration) * dt));
    useScrub.getState().preview(scrub.target, from);
  };

  /** Right stick up/down while watching: volume, one step every 100 ms, the harder pushed the bigger the step. */
  const volumeStick = (y: number, dt: number) => {
    if (y === 0) { volumeAcc = VOLUME_EVERY_MS; return; }
    volumeAcc += dt * 1000;
    if (volumeAcc < VOLUME_EVERY_MS) return;
    volumeAcc = 0;
    useVideoPlayer.getState().setVolume(useSettings.getState().settings.audio.volume - y * VOLUME_STEP);
  };

  /** One frame. Returns false when no pad is connected, which stops the loop until one connects. */
  const frame = (now: number): boolean => {
    const pd = pad();
    if (!pd) { reader.reset(); cancelScrub(); last = null; markMouse(); return false; }
    const input = useSettings.getState().settings.input;
    if (!input.gamepad || !document.hasFocus()) { reader.reset(); cancelScrub(); last = null; return true; }
    const dt = last === null ? 0 : Math.min(0.1, (now - last) / 1000);
    last = now;
    const ctx = currentContext();
    const top = topOverlay();
    const map = effectivePadMap(input.gamepadMap);
    const reading = reader.read({ buttons: pd.buttons, axes: pd.axes }, now, { stickDpad: ctx !== 'player' || top !== null });
    const busy = reading.events.length > 0 || reading.active;
    if (busy) markPad();
    setPadUi({ context: ctx, overlay: top?.kind ?? null });

    for (const ev of reading.events) if (ev.type !== 'release') press(ev.button, ctx, top, map);

    if (ctx === 'player') {
      if (busy) videoEngine.showControls();
      if (top) {
        cancelScrub();
      } else {
        // A push that is mostly up or down is not a scrub: without this, a slightly slanted stick would seek.
        const { x, y } = reading.left;
        let v = Math.abs(x) > 0.2 && Math.abs(x) > Math.abs(y) ? x : 0;
        for (const b of boundTo(map.player, 'pad.scrubForward')) v += level(reading, pd, b);
        for (const b of boundTo(map.player, 'pad.scrubBack')) v -= level(reading, pd, b);
        scrubStick(Math.max(-1, Math.min(1, v)), useVideoPlayer.getState().duration, dt);
        volumeStick(reading.right.y, dt);
      }
    } else {
      if (scrub.start !== null) cancelScrub();
      if (!top && reading.right.y !== 0) {
        const scroller = document.querySelector<HTMLElement>('.scroller');
        if (scroller) scroller.scrollTop += reading.right.y * SCROLL_PX_PER_S * dt;
      }
    }
    return true;
  };

  const loop = (now: number) => {
    raf = 0;
    if (frame(now)) raf = requestAnimationFrame(loop);
  };
  const start = () => { if (raf === 0) raf = requestAnimationFrame(loop); };

  const onConnect = () => {
    if (useSettings.getState().settings.input.gamepad) toast('info', 'Controller connected — press ☰ for the player menu');
    start();
  };
  // The loop stops itself once no pad is left; a disconnect only has to forget what was held.
  const onDisconnect = () => { reader.reset(); cancelScrub(); };
  const onMouse = () => markMouse();
  const passive = { passive: true };

  window.addEventListener('gamepadconnected', onConnect);
  window.addEventListener('gamepaddisconnected', onDisconnect);
  window.addEventListener('mousemove', onMouse, passive);
  window.addEventListener('mousedown', onMouse, passive);
  window.addEventListener('touchstart', onMouse, passive);
  if (pad()) start();

  return () => {
    window.removeEventListener('gamepadconnected', onConnect);
    window.removeEventListener('gamepaddisconnected', onDisconnect);
    window.removeEventListener('mousemove', onMouse);
    window.removeEventListener('mousedown', onMouse);
    window.removeEventListener('touchstart', onMouse);
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    reader.reset();
    cancelScrub();
    markMouse();
    setPadUi({ overlay: null });
  };
}

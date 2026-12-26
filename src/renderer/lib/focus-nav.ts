/**
 * Spatial focus for the controller and the TV remote. Moves focus to the nearest item in a direction
 * (geometry in shared/spatial.ts) and performs the basic select / context / play actions on it.
 */
import { nextInDirection, type Box, type Dir } from '@shared/spatial';

const FOCUSABLE = [
  'button', 'a[href]', 'input', 'select', 'textarea', '[role=button]', '[role=menuitem]', '[role=tab]', '[role=option]', '[role=slider]',
  '[tabindex]:not([tabindex="-1"])'
].join(',');
/** A card's play button is reached through the card (see playFocused), so it is not a stop of its own. */
const SKIP = '.card__play';
const CLICKABLE_INPUTS = ['button', 'checkbox', 'radio', 'submit', 'reset'];

/** Drawn and able to take focus: has a box, is not hidden by CSS or made transparent, and is not inert. */
export function isShown(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0 || el.closest('[inert]')) return false;
  const cv = (el as unknown as { checkVisibility?: (o: { visibilityProperty: boolean; opacityProperty: boolean }) => boolean }).checkVisibility;
  if (cv) return cv.call(el, { visibilityProperty: true, opacityProperty: true });
  for (let n: HTMLElement | null = el; n; n = n.parentElement) {
    const cs = getComputedStyle(n);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
  }
  return true;
}

/** The items a controller can land on inside `root`, in document order. */
export function focusables(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.matches(SKIP) && !(el as HTMLButtonElement).disabled && isShown(el));
}

const boxOf = (el: HTMLElement): Box => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
};

/** The focused element when it is one of `items`, else null. */
export function focusedIn(items: HTMLElement[]): HTMLElement | null {
  const cur = document.activeElement;
  return cur instanceof HTMLElement && items.includes(cur) ? cur : null;
}

/** Focus without the browser's own scroll, then bring the element into view. */
export function focusEl(el: HTMLElement): void {
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** With nothing useful focused: the first card of the main content, else the first item. Returns what it focused. */
export function focusFirst(items: HTMLElement[]): HTMLElement | null {
  const first = items.find((el) => el.classList.contains('card') && el.closest('.scroller')) ?? items[0] ?? null;
  if (first) focusEl(first);
  return first;
}

/**
 * Moves focus one step in `dir` inside `root`. When nothing lies that way on a page, the content scroller
 * moves one step instead: the library grids mount more rows as they scroll, and the next press continues.
 */
export function moveFocus(root: HTMLElement, dir: Dir): void {
  const items = focusables(root);
  const cur = focusedIn(items);
  if (!cur) { focusFirst(items); return; }
  const i = nextInDirection(boxOf(cur), items.map(boxOf), dir);
  if (i >= 0) { focusEl(items[i]!); return; }
  if (root === document.body && (dir === 'up' || dir === 'down')) {
    const scroller = document.querySelector<HTMLElement>('.scroller');
    scroller?.scrollBy({ top: (dir === 'down' ? 1 : -1) * Math.round(scroller.clientHeight * 0.6) });
  }
}

/** Left and right change a focused slider or select, as the arrow keys would. Returns false for anything else. */
export function nudge(el: HTMLElement, dir: 'left' | 'right'): boolean {
  if (el instanceof HTMLInputElement && el.type === 'range') {
    if (dir === 'left') el.stepDown(); else el.stepUp();
    el.dispatchEvent(new Event('input', { bubbles: true }));
    // Settings sliders apply their value on keyup, as the keyboard does.
    el.dispatchEvent(new KeyboardEvent('keyup', { key: dir === 'left' ? 'ArrowLeft' : 'ArrowRight', bubbles: true }));
    return true;
  }
  if (el instanceof HTMLSelectElement) {
    const next = el.selectedIndex + (dir === 'left' ? -1 : 1);
    if (next >= 0 && next < el.options.length) {
      el.selectedIndex = next;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return true;
  }
  return false;
}

/** Select: click the item. Text fields keep focus, so the pad never opens a keyboard. */
export function activate(el: HTMLElement): void {
  if (el instanceof HTMLTextAreaElement) return;
  if (el instanceof HTMLInputElement && !CLICKABLE_INPUTS.includes(el.type)) return;
  el.click();
}

/** Options menu: a contextmenu event at the centre of the item, as a right click would send. */
export function contextAt(el: HTMLElement): void {
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
}

/** Play selected: the card's own play button when it has one, otherwise the item itself. */
export function playFocused(el: HTMLElement): void {
  const play = el.closest('.card')?.querySelector<HTMLElement>('.card__play');
  (play ?? el).click();
}

/**
 * Pointer tilt for the "tilt" card-hover look. One delegated listener on the document sets --tilt-x and
 * --tilt-y on the artwork of the card under the pointer, so no card needs its own handlers. It does nothing
 * unless the look is "tilt" and motion is allowed (the CSS in looks.css reads the two variables).
 *
 * The listener is keyed on the card, not the artwork: a tilted artwork projects smaller on one side, and
 * tracking the artwork would drop the tilt (and the hover) as soon as the pointer reached that side.
 */

const MAX_DEG = 7;

let started = false;
let activeCard: HTMLElement | null = null;
let pending: { card: HTMLElement; art: HTMLElement; x: number; y: number } | null = null;
let frame = 0;

const artOf = (card: HTMLElement): HTMLElement | null => card.querySelector<HTMLElement>(':scope > .card__art');
const tiltOn = () => document.documentElement.dataset.cardMotion === 'tilt' && document.documentElement.dataset.reduceMotion !== 'true';

function clear(card: HTMLElement): void {
  const art = artOf(card);
  art?.style.removeProperty('--tilt-x');
  art?.style.removeProperty('--tilt-y');
}

/** Runs once per frame: the pointer may move many times between paints. */
function paint(): void {
  frame = 0;
  const p = pending;
  pending = null;
  if (!p || !p.card.isConnected) return;
  // The card is never transformed, so its rect is stable; the artwork sits at its top-left, untransformed.
  const r = p.card.getBoundingClientRect();
  const w = p.art.offsetWidth;
  const h = p.art.offsetHeight;
  if (!w || !h) return;
  const clamp = (v: number) => Math.min(1, Math.max(-1, v));
  const nx = clamp(((p.x - r.left) / w) * 2 - 1);
  const ny = clamp(((p.y - r.top) / h) * 2 - 1);
  // Tilt toward the pointer: the edge nearest it comes forward.
  p.art.style.setProperty('--tilt-x', `${(ny * MAX_DEG).toFixed(2)}deg`);
  p.art.style.setProperty('--tilt-y', `${(-nx * MAX_DEG).toFixed(2)}deg`);
}

function onMove(e: PointerEvent): void {
  const card = (e.target instanceof Element ? e.target : null)?.closest<HTMLElement>('.card') ?? null;
  if (activeCard && activeCard !== card) clear(activeCard);
  activeCard = card;
  const art = card ? artOf(card) : null;
  if (!card || !art) return;
  if (!tiltOn()) { clear(card); return; }
  pending = { card, art, x: e.clientX, y: e.clientY };
  if (!frame) frame = requestAnimationFrame(paint);
}

function onOut(e: PointerEvent): void {
  const card = (e.target instanceof Element ? e.target : null)?.closest<HTMLElement>('.card');
  if (!card) return;
  if (e.relatedTarget instanceof Node && card.contains(e.relatedTarget)) return;
  clear(card);
  if (activeCard === card) activeCard = null;
}

/** Idempotent: call once at start-up. */
export function startCardTilt(): void {
  if (started) return;
  started = true;
  document.addEventListener('pointermove', onMove, { passive: true });
  document.addEventListener('pointerout', onOut, { passive: true });
}

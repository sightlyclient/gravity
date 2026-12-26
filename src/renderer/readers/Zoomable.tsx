import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isTouchInput, swipeDirection } from '@shared/touch';

interface Props {
  children: ReactNode;
  /** Reset zoom/pan when this value changes (e.g. the page index). */
  resetKey: unknown;
  maxZoom?: number;
  zoom: number;
  onZoom: (z: number) => void;
  /** Click without drag (for page-turn zones). */
  onTap?: (x: number, width: number) => void;
  /** One-finger swipe on touch while not zoomed. 'left' means the finger moved left. */
  onSwipe?: (dir: 'left' | 'right') => void;
  className?: string;
}

/**
 * Pinch/scroll-wheel/double-click zoom toward the pointer, drag to pan, with the pan clamped so
 * the picture can never be lost off-screen. Works for images and rendered pages.
 */
export function Zoomable({ children, resetKey, maxZoom = 8, zoom, onZoom, onTap, onSwipe, className = '' }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; px: number; py: number; moved: boolean } | null>(null);
  // Touch and pen fingers that are down. Two of them pinch-zoom; `multi` keeps the rest of that gesture from being a tap or swipe.
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; zoom: number } | null>(null);
  const multi = useRef(false);

  useEffect(() => { setPan({ x: 0, y: 0 }); }, [resetKey]);
  useEffect(() => { if (zoom <= 1) setPan({ x: 0, y: 0 }); }, [zoom]);

  const clamp = (p: { x: number; y: number }, z: number) => {
    const r = box.current!.getBoundingClientRect();
    const mx = Math.max(0, (r.width * (z - 1)) / 2), my = Math.max(0, (r.height * (z - 1)) / 2);
    return { x: Math.max(-mx, Math.min(mx, p.x)), y: Math.max(-my, Math.min(my, p.y)) };
  };

  const zoomAt = (next: number, cx: number, cy: number) => {
    const z = Math.max(1, Math.min(maxZoom, next));
    const r = box.current!.getBoundingClientRect();
    const dx = cx - (r.left + r.width / 2), dy = cy - (r.top + r.height / 2);
    // Keep the point under the cursor stationary.
    const k = z / zoom;
    setPan((p) => clamp({ x: dx - (dx - p.x) * k, y: dy - (dy - p.y) * k }, z));
    onZoom(z);
  };

  useEffect(() => {
    const el = box.current!;
    const wheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) && zoom <= 1) return; // plain wheel scrolls/turns pages
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) zoomAt(zoom * Math.exp(-e.deltaY * 0.0075), e.clientX, e.clientY);
      else setPan((p) => clamp({ x: p.x - e.deltaX, y: p.y - e.deltaY }, zoom));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });

  return (
    <div
      ref={box} className={`zoomable ${zoom > 1 ? 'is-zoomed' : ''} ${className}`}
      onPointerDown={(e) => {
        box.current!.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y, moved: false };
        if (!isTouchInput(e.pointerType)) return;
        touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touches.current.size > 1) {
          // A second finger turns the gesture into a pinch: no pan, tap or swipe until every finger lifts.
          const [a, b] = [...touches.current.values()];
          pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom };
          drag.current = null;
          multi.current = true;
        }
      }}
      onPointerMove={(e) => {
        const t = touches.current;
        if (t.has(e.pointerId)) {
          t.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (t.size > 1 && pinch.current) {
            const [a, b] = [...t.values()];
            const ratio = Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.current.dist);
            zoomAt(pinch.current.zoom * ratio, (a.x + b.x) / 2, (a.y + b.y) / 2);
            return;
          }
        }
        const d = drag.current;
        if (!d) return;
        const dx = e.clientX - d.x, dy = e.clientY - d.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
        if (zoom > 1 && d.moved) setPan(clamp({ x: d.px + dx, y: d.py + dy }, zoom));
      }}
      onPointerUp={(e) => {
        const t = touches.current;
        const touch = t.delete(e.pointerId);
        if (t.size === 0) { multi.current = false; pinch.current = null; }
        const d = drag.current;
        drag.current = null;
        box.current!.releasePointerCapture(e.pointerId);
        if (multi.current || !d) return;
        if (touch && zoom <= 1 && onSwipe) {
          const dir = swipeDirection(e.clientX - d.x, e.clientY - d.y);
          if (dir) { onSwipe(dir); return; }
        }
        if (!d.moved && onTap) { const r = box.current!.getBoundingClientRect(); onTap(e.clientX - r.left, r.width); }
      }}
      onPointerCancel={(e) => {
        if (!touches.current.delete(e.pointerId) || touches.current.size > 0) return;
        multi.current = false; pinch.current = null; drag.current = null;
      }}
      onDoubleClick={(e) => zoomAt(zoom > 1.05 ? 1 : 2.5, e.clientX, e.clientY)}
    >
      <div className="zoomable__inner" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>{children}</div>
    </div>
  );
}

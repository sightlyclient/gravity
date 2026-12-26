import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { useSettings } from '../state/settings';
import { toast } from '../state/ui';
import '../styles/fun.css';

/** The burst on screen. Its id changes with each new one; 0 means none is showing. */
const useBurst = create<{ id: number; fire: () => void; clear: () => void }>((set) => ({
  id: 0,
  fire: () => set((s) => ({ id: s.id + 1 })),
  clear: () => set({ id: 0 })
}));

const BURST_MS = 2500;
const PIECES = 164;
/** The first pieces take the accent colour; the rest are a few other bright ones. */
const ACCENT_PIECES = 140;
const OTHER_COLOURS = ['#ffd60a', '#ff375f', '#30d158', '#64d2ff', '#bf5af2'];
/** Per 60 fps frame, so the burst looks the same on a slow or fast display. */
const GRAVITY = 0.22;
const DRAG = 0.985;

/** Say something good happened: a toast, plus a confetti burst unless motion is reduced. Does nothing when celebrations are off. */
export function celebrate(message: string): void {
  if (!useSettings.getState().settings.appearance.celebrations) return;
  toast('success', message);
  if (document.documentElement.dataset.reduceMotion !== 'true') useBurst.getState().fire();
}

/** Mount once near the root. It draws the burst whenever `celebrate` fires one. */
export function CelebrationHost() {
  const id = useBurst((s) => s.id);
  return id ? <Burst key={id} /> : null;
}

interface Piece {
  x: number; y: number; vx: number; vy: number; w: number; h: number;
  rot: number; spin: number; flip: number; flipSpeed: number; colour: string;
}

function accentColour(): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  return v && CSS.supports('color', v) ? v : '#0a62e8';
}

function spawn(w: number, h: number): Piece[] {
  const accent = accentColour();
  return Array.from({ length: PIECES }, (_, i) => {
    // An upward cone from just below the middle: the pieces fan out, then fall.
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 0.8;
    const speed = 7 + Math.random() * 10;
    return {
      x: w / 2 + (Math.random() - 0.5) * w * 0.2, y: h * 0.6,
      vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
      w: 6 + Math.random() * 5, h: 9 + Math.random() * 6,
      rot: Math.random() * Math.PI * 2, spin: (Math.random() - 0.5) * 0.3,
      flip: Math.random() * Math.PI * 2, flipSpeed: 0.04 + Math.random() * 0.08,
      colour: i < ACCENT_PIECES ? accent : OTHER_COLOURS[i % OTHER_COLOURS.length]!
    };
  });
}

/** One burst on a full-window canvas. Stops its animation and removes itself when the time is up. */
function Burst() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) {
      useBurst.getState().clear();
      return;
    }
    const w = window.innerWidth;
    const h = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const pieces = spawn(w, h);
    const start = performance.now();
    let last = start;
    let raf = 0;
    const frame = (now: number) => {
      const t = now - start;
      // A slow frame moves things further in one step, but the step is capped so nothing jumps across the screen.
      const step = Math.min(3, (now - last) / (1000 / 60));
      last = now;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.globalAlpha = Math.max(0, Math.min(1, (BURST_MS - t) / 600));
      for (const p of pieces) {
        p.vy += GRAVITY * step;
        p.vx *= DRAG ** step;
        p.vy *= DRAG ** step;
        p.x += p.vx * step;
        p.y += p.vy * step;
        p.rot += p.spin * step;
        p.flip += p.flipSpeed * step;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.scale(1, Math.cos(p.flip));
        ctx.fillStyle = p.colour;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
      if (t < BURST_MS) raf = requestAnimationFrame(frame);
      else useBurst.getState().clear();
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} className="confetti" aria-hidden="true" />;
}

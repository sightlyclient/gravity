/**
 * Pure maths and presets for audio and picture tuning: the sound enhancer, volume boost,
 * video filters and zoom/pan. The DOM, Web Audio and WebGL parts live in the renderer.
 */

const clamp = (v: number, lo: number, hi: number, fallback = lo) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const round = (v: number) => Math.round(v * 1000) / 1000;

// ---- volume boost ---------------------------------------------------------------------------

export const BOOST_MAX = 3;

/** One volume key press. Past 100 % it grows the boost; going down, the boost is given back first. */
export function stepVolume(volume: number, boost: number, delta: number): { volume: number; boost: number } {
  if (delta > 0 && volume >= 1) return { volume: 1, boost: round(clamp(boost + delta, 1, BOOST_MAX)) };
  if (delta < 0 && boost > 1) return { volume, boost: round(clamp(boost + delta, 1, BOOST_MAX)) };
  return { volume: round(clamp(volume + delta, 0, 1)), boost };
}

// ---- sound enhancer -------------------------------------------------------------------------

/** Every dial runs 0–1. */
export interface Enhancer {
  enabled: boolean;
  clarity: number;
  ambience: number;
  surround: number;
  bass: number;
  dynamics: number;
}

export const ENHANCER_DIALS = [
  { key: 'clarity', label: 'Clarity', hint: 'Brings back detail and crisp dialogue' },
  { key: 'ambience', label: 'Ambience', hint: 'Adds a sense of room' },
  { key: 'surround', label: 'Surround', hint: 'Widens the stereo image' },
  { key: 'bass', label: 'Bass', hint: 'Deeper low end' },
  { key: 'dynamics', label: 'Dynamic boost', hint: 'Louder and fuller without clipping' }
] as const;

export const NEUTRAL_ENHANCER: Enhancer = { enabled: false, clarity: 0, ambience: 0, surround: 0, bass: 0, dynamics: 0 };

const enhancer = (clarity: number, ambience: number, surround: number, bass: number, dynamics: number): Enhancer => ({ enabled: true, clarity, ambience, surround, bass, dynamics });

export const ENHANCER_PRESETS: { name: string; values: Enhancer }[] = [
  { name: 'Music', values: enhancer(0.4, 0.1, 0.3, 0.3, 0.3) },
  { name: 'Movie', values: enhancer(0.3, 0.2, 0.55, 0.4, 0.2) },
  { name: 'Dialogue', values: enhancer(0.7, 0, 0, 0, 0.5) },
  { name: 'Headphones', values: enhancer(0.3, 0.25, 0.45, 0.25, 0.15) },
  { name: 'Small speakers', values: enhancer(0.5, 0, 0.2, 0.6, 0.6) }
];

export const isEnhancerActive = (e: Enhancer): boolean => e.enabled && ENHANCER_DIALS.some((d) => e[d.key] > 0);

export function clampEnhancer(e: Enhancer): Enhancer {
  const out = { ...e };
  for (const d of ENHANCER_DIALS) out[d.key] = clamp(e[d.key], 0, 1);
  return out;
}

// ---- picture filters ------------------------------------------------------------------------

export interface Picture {
  brightness: number;
  contrast: number;
  saturation: number;
  gamma: number;
  hue: number;
  temperature: number;
  sharpness: number;
  deband: number;
  vignette: number;
  grain: number;
}

export const PICTURE_DIALS: { key: keyof Picture; label: string; min: number; max: number; step: number; neutral: number }[] = [
  { key: 'brightness', label: 'Brightness', min: -0.3, max: 0.3, step: 0.01, neutral: 0 },
  { key: 'contrast', label: 'Contrast', min: 0.5, max: 1.5, step: 0.01, neutral: 1 },
  { key: 'saturation', label: 'Saturation', min: 0, max: 2, step: 0.01, neutral: 1 },
  { key: 'gamma', label: 'Gamma', min: 0.5, max: 2, step: 0.01, neutral: 1 },
  { key: 'temperature', label: 'Warmth', min: -1, max: 1, step: 0.02, neutral: 0 },
  { key: 'hue', label: 'Hue', min: -180, max: 180, step: 1, neutral: 0 },
  { key: 'sharpness', label: 'Sharpen', min: 0, max: 1, step: 0.02, neutral: 0 },
  { key: 'deband', label: 'Deband', min: 0, max: 1, step: 0.02, neutral: 0 },
  { key: 'vignette', label: 'Vignette', min: 0, max: 1, step: 0.02, neutral: 0 },
  { key: 'grain', label: 'Film grain', min: 0, max: 1, step: 0.02, neutral: 0 }
];

export const NEUTRAL_PICTURE: Picture = { brightness: 0, contrast: 1, saturation: 1, gamma: 1, hue: 0, temperature: 0, sharpness: 0, deband: 0, vignette: 0, grain: 0 };

const look = (name: string, patch: Partial<Picture>) => ({ name, picture: { ...NEUTRAL_PICTURE, ...patch } });

export const PICTURE_LOOKS: { name: string; picture: Picture }[] = [
  look('Original', {}),
  look('Vivid', { contrast: 1.08, saturation: 1.3, sharpness: 0.3 }),
  look('Cinema', { contrast: 1.06, saturation: 0.95, gamma: 0.95, temperature: 0.16, vignette: 0.3 }),
  look('Anime', { saturation: 1.18, sharpness: 0.55, deband: 0.6 }),
  look('Lift shadows', { gamma: 1.3, contrast: 0.98 }),
  look('Night', { brightness: -0.04, contrast: 0.94, temperature: 0.55 }),
  look('Black & white', { saturation: 0, contrast: 1.12 }),
  look('Old film', { saturation: 0.6, temperature: 0.4, vignette: 0.55, grain: 0.45 })
];

export const isNeutralPicture = (p: Picture): boolean => PICTURE_DIALS.every((d) => Math.abs(p[d.key] - d.neutral) < 0.001);

export function clampFilters(p: Picture): Picture {
  const out = { ...p };
  for (const d of PICTURE_DIALS) out[d.key] = clamp(p[d.key], d.min, d.max, d.neutral);
  return out;
}

// ---- zoom & pan -----------------------------------------------------------------------------

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 5;

/** `panX`/`panY` are fractions of the player's width/height. */
export interface View { zoom: number; panX: number; panY: number }

export const NEUTRAL_VIEW: View = { zoom: 1, panX: 0, panY: 0 };

export function clampView(v: View): View {
  const zoom = round(clamp(v.zoom, ZOOM_MIN, ZOOM_MAX));
  const max = (zoom - 1) / 2;
  // `+ 0` turns -0 into 0.
  return { zoom, panX: round(clamp(v.panX, -max, max, 0)) + 0, panY: round(clamp(v.panY, -max, max, 0)) + 0 };
}

/** Multiply the zoom while keeping the point at (x, y) — measured from the centre, as a fraction — where it is. */
export function zoomAt(v: View, factor: number, x = 0, y = 0): View {
  const zoom = clamp(v.zoom * factor, ZOOM_MIN, ZOOM_MAX);
  const k = zoom / v.zoom;
  return clampView({ zoom, panX: x - (x - v.panX) * k, panY: y - (y - v.panY) * k });
}

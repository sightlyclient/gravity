/**
 * Light and dark variants of any #rrggbb accent, in the same shape as the presets in settings.ts.
 * `light` is the fill behind white text and the accent as text on light surfaces; `dark` is the
 * accent as text on dark surfaces. Each one moves toward black or white only as far as WCAG AA (4.5:1)
 * requires, so a colour that already passes comes back unchanged.
 */

type Rgb = [number, number, number];

const AA = 4.5;
/** The Paper theme background, the lightest surface the light variant has to read on. */
const PAPER: Rgb = [0xfb, 0xf7, 0xef];
/** The darkest common dark surface; the dark variant must pass on it, and so on every darker surface. */
const DARK_SURFACE: Rgb = [0x2a, 0x2a, 0x32];

function luminance([r, g, b]: Rgb): number {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Largest luminance that gives white text 4.5:1, and gives 4.5:1 as text on paper. */
const LIGHT_MAX = Math.min(1.05 / AA - 0.05, (luminance(PAPER) + 0.05) / AA - 0.05);
/** Smallest luminance that gives 4.5:1 against the dark surface. */
const DARK_MIN = AA * (luminance(DARK_SURFACE) + 0.05) - 0.05;

/** Move `rgb` toward `toward` (0 = black, 255 = white) by the smallest amount for which `ok` holds. */
function nudge(rgb: Rgb, toward: 0 | 255, ok: (c: Rgb) => boolean): Rgb {
  if (ok(rgb)) return rgb;
  // Mixing toward black or white is monotonic in luminance, so bisect the mix amount.
  const at = (t: number): Rgb => rgb.map((v) => Math.round(v + (toward - v) * t)) as Rgb;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    if (ok(at(mid))) hi = mid;
    else lo = mid;
  }
  return at(hi);
}

const toHex = (c: Rgb) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;

export function accentFromHex(value: string): { light: string; dark: string } | null {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) return null;
  const n = parseInt(value.slice(1), 16);
  const rgb: Rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const light = nudge(rgb, 0, (c) => luminance(c) <= LIGHT_MAX);
  const dark = nudge(rgb, 255, (c) => luminance(c) >= DARK_MIN);
  return { light: toHex(light), dark: toHex(dark) };
}

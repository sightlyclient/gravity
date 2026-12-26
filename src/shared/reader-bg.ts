/** Backgrounds for the manga and comic reader: named presets, or any #rrggbb the reader picks. */
export const READER_PRESETS = [
  { id: 'black', label: 'Black', bg: '#000000', fg: '#ffffff' },
  { id: 'dark', label: 'Dark', bg: '#17171a', fg: '#ffffff' },
  { id: 'grey', label: 'Warm grey', bg: '#45413d', fg: '#ffffff' },
  { id: 'navy', label: 'Navy', bg: '#111b2e', fg: '#ffffff' },
  { id: 'forest', label: 'Forest', bg: '#14241b', fg: '#ffffff' },
  { id: 'sepia', label: 'Sepia', bg: '#f1e7d0', fg: '#3b2f1e' },
  { id: 'cream', label: 'Cream', bg: '#faf4e4', fg: '#2f2a1f' },
  { id: 'white', label: 'White', bg: '#ffffff', fg: '#111111' }
] as const;

const HEX = /^#[0-9a-f]{6}$/i;

export function isReaderBackground(value: string): boolean {
  return value === 'system' || HEX.test(value) || READER_PRESETS.some((p) => p.id === value);
}

/** Black or white, whichever has the higher WCAG contrast on `hex`. */
function textOn(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  const lum = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  return (lum + 0.05) / 0.05 > 1.05 / (lum + 0.05) ? '#000000' : '#ffffff';
}

/** Page surround and text colour for a stored reader background. */
export function readerColours(value: string): { bg: string; fg: string } {
  if (value === 'system') return { bg: 'var(--bg)', fg: 'var(--label)' };
  if (HEX.test(value)) return { bg: value, fg: textOn(value) };
  const p = READER_PRESETS.find((x) => x.id === value) ?? READER_PRESETS[1];
  return { bg: p.bg, fg: p.fg };
}

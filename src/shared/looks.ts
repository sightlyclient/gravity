import { ACCENTS, BACKDROPS, CARD_MOTIONS, CORNER_STYLES, UI_FONTS, type Settings, type ThemeName } from './settings';

/** The appearance settings a look controls. Each look sets all of them, so applying one is a complete change. */
export type LookKey = 'theme' | 'accent' | 'corners' | 'font' | 'backdrop' | 'cardMotion' | 'cardTitles';
export const LOOK_KEYS: readonly LookKey[] = ['theme', 'accent', 'corners', 'font', 'backdrop', 'cardMotion', 'cardTitles'];
export type LookAppearance = Pick<Settings['appearance'], LookKey>;

export interface Look { id: string; label: string; hint: string; appearance: LookAppearance }

export const LOOKS: Look[] = [
  { id: 'classic', label: 'Classic', hint: 'Gravity as it has always looked', appearance: { theme: 'system', accent: 'blue', corners: 'soft', font: 'system', backdrop: 'plain', cardMotion: 'lift', cardTitles: true } },
  { id: 'cinema', label: 'Cinema', hint: 'Midnight, sharp corners, titles on hover', appearance: { theme: 'midnight', accent: 'red', corners: 'sharp', font: 'system', backdrop: 'plain', cardMotion: 'tilt', cardTitles: false } },
  { id: 'cosy', label: 'Cosy', hint: 'Paper, warm orange, serif', appearance: { theme: 'paper', accent: 'orange', corners: 'round', font: 'serif', backdrop: 'plain', cardMotion: 'lift', cardTitles: true } },
  { id: 'neon', label: 'Neon', hint: 'Synthwave, pink, rounded with a grid', appearance: { theme: 'synthwave', accent: 'pink', corners: 'round', font: 'rounded', backdrop: 'grid', cardMotion: 'tilt', cardTitles: true } },
  { id: 'deepsea', label: 'Deep Sea', hint: 'Ocean blues under an aurora', appearance: { theme: 'ocean', accent: 'blue', corners: 'soft', font: 'system', backdrop: 'aurora', cardMotion: 'lift', cardTitles: true } },
  { id: 'terminal', label: 'Terminal', hint: 'Forest green, monospace, no hover motion', appearance: { theme: 'forest', accent: 'green', corners: 'sharp', font: 'mono', backdrop: 'grid', cardMotion: 'none', cardTitles: true } }
];

/** Themes a surprise look may use: not "system" (it depends on the OS) and not "contrast" (an accessibility mode). */
const SURPRISE_THEMES: ThemeName[] = ['light', 'dark', 'midnight', 'paper', 'ocean', 'forest', 'sunset', 'synthwave'];

/** A random look. Titles always stay on, so a surprise never hides what a card is. */
export function shuffleLook(random: () => number = Math.random): LookAppearance {
  const pick = <T,>(list: readonly T[]): T => {
    const i = Math.floor(random() * list.length);
    return list[Number.isFinite(i) ? Math.min(list.length - 1, Math.max(0, i)) : 0]!;
  };
  return {
    theme: pick(SURPRISE_THEMES),
    accent: pick(Object.keys(ACCENTS)),
    corners: pick(CORNER_STYLES),
    font: pick(UI_FONTS),
    backdrop: pick(BACKDROPS),
    cardMotion: pick(CARD_MOTIONS),
    cardTitles: true
  };
}

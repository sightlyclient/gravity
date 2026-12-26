import type { ThemeName } from '@shared/settings';

/** Theme tiles: the page, sidebar and text colours of each theme, for the preview swatches. */
export const THEMES: { id: ThemeName; label: string; bg: string; side: string; text: string }[] = [
  { id: 'system', label: 'Automatic', bg: 'linear-gradient(105deg, #ffffff 50%, #161618 50%)', side: 'linear-gradient(105deg, #f3f3f6 50%, #1e1e22 50%)', text: '#888' },
  { id: 'light', label: 'Light', bg: '#ffffff', side: '#f3f3f6', text: '#1d1d1f' },
  { id: 'dark', label: 'Dark', bg: '#161618', side: '#1e1e22', text: '#f5f5f7' },
  { id: 'midnight', label: 'Midnight', bg: '#000000', side: '#0a0a0b', text: '#f5f5f7' },
  { id: 'paper', label: 'Paper', bg: '#fbf7ef', side: '#f2ecdf', text: '#2b2620' },
  { id: 'ocean', label: 'Ocean', bg: '#071520', side: '#0b1e2b', text: '#eef6f9' },
  { id: 'forest', label: 'Forest', bg: '#08120c', side: '#0d1b12', text: '#eef7f0' },
  { id: 'sunset', label: 'Sunset', bg: '#1a0e1c', side: '#22132a', text: '#fbeee8' },
  { id: 'synthwave', label: 'Synthwave', bg: '#120a22', side: '#1a1030', text: '#f4eeff' },
  { id: 'contrast', label: 'High Contrast', bg: '#000000', side: '#000000', text: '#ffffff' }
];

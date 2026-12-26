import { create } from 'zustand';
import { accentFromHex } from '@shared/accent';
import { ACCENTS, DEFAULT_SETTINGS, mergeSettings, type Settings } from '@shared/settings';
import type { DeepPartial } from '@shared/ipc';
import { invoke, on } from '../api';
import { startCardTilt } from '../lib/card-tilt';

interface SettingsState {
  settings: Settings;
  ready: boolean;
  update: (patch: DeepPartial<Settings>) => void;
  reset: () => Promise<void>;
}

export const useSettings = create<SettingsState>((set, get) => ({
  settings: structuredClone(DEFAULT_SETTINGS),
  ready: false,
  update: (patch) => {
    // Optimistic: the UI reflects the change immediately; main confirms via settings:changed.
    set({ settings: mergeSettings(structuredClone(get().settings), patch) });
    void invoke('settings:set', patch).catch((err) => console.warn('settings:set failed', err));
  },
  reset: async () => {
    set({ settings: await invoke('settings:reset') });
  }
}));

export const getSettings = () => useSettings.getState().settings;

/** Push settings into the document: theme, accent, looks, text scale, motion/transparency preferences. */
export function applySettings(s: Settings, nativeMaterial: boolean): void {
  const root = document.documentElement;
  const a = s.appearance;
  root.dataset.theme = a.theme;
  root.dataset.material = nativeMaterial ? 'native' : 'css';
  root.dataset.density = a.density;
  root.dataset.corners = a.corners;
  root.dataset.font = a.font;
  root.dataset.backdrop = a.backdrop;
  root.dataset.cardMotion = a.cardMotion;
  root.dataset.cardTitles = String(a.cardTitles);
  root.style.setProperty('--text-scale', String(a.textScale));
  const preset = Object.prototype.hasOwnProperty.call(ACCENTS, a.accent) ? ACCENTS[a.accent] : undefined;
  const accent = preset ?? accentFromHex(a.accent) ?? ACCENTS.blue!;
  root.style.setProperty('--accent-l', accent.light);
  root.style.setProperty('--accent-d', accent.dark);
  const sidebar = { small: 200, medium: 236, large: 272 }[a.sidebarSize];
  root.style.setProperty('--sidebar-w', `${sidebar}px`);
  root.style.setProperty('--poster-w', `${a.posterSize}px`);
  const reduceMotion = a.reduceMotion === 'system' ? matchMedia('(prefers-reduced-motion: reduce)').matches : a.reduceMotion === 'on';
  const reduceTransparency = a.reduceTransparency === 'system' ? matchMedia('(prefers-reduced-transparency: reduce)').matches : a.reduceTransparency === 'on';
  root.dataset.reduceMotion = String(reduceMotion);
  root.dataset.reduceTransparency = String(reduceTransparency);
}

export async function initSettings(nativeMaterial: boolean): Promise<void> {
  const initial = await invoke('settings:get');
  useSettings.setState({ settings: initial, ready: true });
  applySettings(initial, nativeMaterial);
  startCardTilt();
  on('settings:changed', (s) => {
    useSettings.setState({ settings: s });
    applySettings(s, nativeMaterial);
  });
  for (const q of ['(prefers-reduced-motion: reduce)', '(prefers-reduced-transparency: reduce)']) {
    matchMedia(q).addEventListener('change', () => applySettings(getSettings(), nativeMaterial));
  }
}

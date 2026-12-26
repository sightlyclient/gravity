import { create } from 'zustand';
import type { AppInfo, WindowState } from '@shared/types';
import { invoke, on } from '../api';

interface AppState {
  info: AppInfo | null;
  win: WindowState;
}

export const useApp = create<AppState>(() => ({
  info: null,
  win: { fullscreen: false, maximized: false, mode: 'normal', alwaysOnTop: false, focused: true }
}));

export async function initApp(): Promise<AppInfo> {
  // ffmpeg is detected in the background, so its result can arrive after app:info (listener is attached first).
  on('ffmpeg:info', (ffmpeg) => useApp.setState((s) => (s.info ? { info: { ...s.info, ffmpeg } } : s)));
  const info = await invoke('app:info');
  useApp.setState({ info, win: await invoke('window:state') });
  on('window:state', (win) => useApp.setState({ win }));
  return info;
}

import { create } from 'zustand';

/** Minutes, 'end' (stop when the song playing finishes), or 'off'. */
export type SleepChoice = 'off' | 15 | 30 | 45 | 60 | 90 | 'end';
export const SLEEP_CHOICES: readonly SleepChoice[] = ['off', 15, 30, 45, 60, 90, 'end'];
/** How long the volume takes to fade out once a timed sleep is due. */
export const SLEEP_FADE_SEC = 8;

export function sleepLabel(c: SleepChoice): string {
  if (c === 'off') return 'Off';
  if (c === 'end') return 'End of current song';
  return `${c} minutes`;
}

/** Time left as m:ss, or h:mm:ss from an hour up. */
export function formatSleepRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

interface SleepTimerState {
  choice: SleepChoice;
  /** When a timed sleep is due (epoch ms). Null for 'off' and 'end'. */
  endsAt: number | null;
  /** True while the volume is fading out. */
  fading: boolean;
  /** Record a new choice. The music engine owns the actual timer and the fade. */
  arm: (choice: SleepChoice, now?: number) => void;
  setFading: (on: boolean) => void;
  clear: () => void;
}

export const useSleepTimer = create<SleepTimerState>((set) => ({
  choice: 'off',
  endsAt: null,
  fading: false,
  arm: (choice, now = Date.now()) => set({ choice, endsAt: typeof choice === 'number' ? now + choice * 60_000 : null, fading: false }),
  setFading: (on) => set({ fading: on }),
  clear: () => set({ choice: 'off', endsAt: null, fading: false })
}));

import { create } from 'zustand';

interface ScrubState {
  /** Time the seek preview shows, or null while hidden. */
  t: number | null;
  /** Where the seek or scrub started, for the "+30 s" label. */
  from: number;
  /** True while the user is dragging; the seek only happens on commit(). */
  pending: boolean;
  /** A seek already happened: show the preview for 900 ms. Consecutive flashes keep the first `from`. Ignored while a scrub is pending. */
  flash: (target: number, from: number) => void;
  /** The user is scrubbing: show the preview until commit() or cancel(). */
  preview: (target: number, from: number) => void;
  /** If a scrub is pending, seek to its target. Then hide. */
  commit: (seek: (t: number) => void) => void;
  cancel: () => void;
}

const FLASH_MS = 900;

export const useScrub = create<ScrubState>((set, get) => {
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  const clearTimer = () => {
    if (hideTimer !== undefined) clearTimeout(hideTimer);
    hideTimer = undefined;
  };
  return {
    t: null,
    from: 0,
    pending: false,
    flash(target, from) {
      if (get().pending) return;
      clearTimer();
      const continuing = get().t !== null;
      set({ t: target, from: continuing ? get().from : from, pending: false });
      hideTimer = setTimeout(() => {
        hideTimer = undefined;
        if (!get().pending) set({ t: null });
      }, FLASH_MS);
    },
    preview(target, from) {
      clearTimer();
      set({ t: target, from, pending: true });
    },
    commit(seek) {
      clearTimer();
      const { pending, t } = get();
      if (pending && t !== null) seek(t);
      set({ t: null, pending: false });
    },
    cancel() {
      clearTimer();
      set({ t: null, pending: false });
    }
  };
});

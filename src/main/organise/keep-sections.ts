/**
 * A section can follow a folder, and Clean Up can move a show out of it. Whatever a linked folder held before a
 * pass and no longer holds after it is added to the section by library entry, so nothing drops out.
 */
import { anchorOf, isInFolder } from '@shared/sections';
import type { Db } from '../db/database';
import type { SettingsStore } from '../settings-store';

interface Video { id: number; size: number; path: string }

export async function keepSectionMembers<T>(db: Db, settings: SettingsStore, run: () => Promise<T>): Promise<T> {
  const videos = () => db.all<Video>("SELECT id, size, path FROM media WHERE kind = 'video' AND missing = 0");
  const inside = (v: Video, folders: string[]) => folders.some((f) => isInFolder(v.path, f));
  const before = videos();
  const held = new Map(settings.get().sections.map((s) => [s.id, before.filter((v) => inside(v, s.folders)).map(anchorOf)]));
  try {
    return await run();
  } finally {
    // Also after a pass that failed partway: some files may already have moved.
    const after = new Map(videos().map((v) => [anchorOf(v), v]));
    let changed = false;
    const sections = settings.get().sections.map((s) => {
      const lost = (held.get(s.id) ?? []).filter((a) => {
        const v = after.get(a);
        return v && !inside(v, s.folders) && !s.anchors.includes(a);
      });
      if (lost.length === 0) return s;
      changed = true;
      return { ...s, anchors: [...s.anchors, ...lost] };
    });
    if (changed) settings.set({ sections });
  }
}

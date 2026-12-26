/** User-made sidebar sections ("Anime"): folders that fill themselves, plus shows and videos added by hand. */

export interface Section {
  id: string;
  name: string;
  /** Every video under these folders belongs to the section. */
  folders: string[];
  /** Shows added by hand (lower-cased series name). */
  shows: string[];
  /** Movies and other videos added by hand (file paths). */
  files: string[];
  /**
   * What was added by hand, by library entry (`anchorOf`), which survives a rename or move; `shows` and `files`
   * cover entries the library has since re-created.
   */
  anchors: string[];
}

/** Library ids can be reused once an item is purged, so the size is checked too. */
export const anchorOf = (v: { id: number; size: number }): string => `${v.id}:${v.size}`;

export const newSection = (id: string, name: string): Section => ({ id, name: name.trim().slice(0, 40) || 'New Section', folders: [], shows: [], files: [], anchors: [] });

/** Drop anything a hand-edited or imported settings file got wrong. */
export function sanitizeSections(value: unknown): Section[] {
  if (!Array.isArray(value)) return [];
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : []);
  const seen = new Set<string>();
  const out: Section[] = [];
  for (const v of value as Partial<Section>[]) {
    if (!v || typeof v.id !== 'string' || !v.id || typeof v.name !== 'string' || !v.name.trim() || seen.has(v.id)) continue;
    seen.add(v.id);
    out.push({ id: v.id, name: v.name.trim().slice(0, 40), folders: strings(v.folders), shows: strings(v.shows), files: strings(v.files), anchors: strings(v.anchors) });
  }
  return out;
}

/** Windows paths ignore case and accept either slash. */
const norm = (p: string): string => {
  const windows = /^[a-z]:|\\/i.test(p);
  const s = windows ? p.replace(/\\/g, '/').toLowerCase() : p;
  return s.replace(/\/+$/, '');
};

export const isInFolder = (path: string, folder: string): boolean => norm(path).startsWith(`${norm(folder)}/`);

interface Video { id: number; size: number; path: string; vclass: string | null; series: string | null }

/** Which videos a section holds: the keys of its shows, and its stand-alone videos. */
export function sectionMembers<T extends Video>(section: Section, videos: readonly T[]): { showKeys: Set<string>; singles: T[] } {
  const showKeys = new Set(section.shows.map((s) => s.toLowerCase()));
  const files = new Set(section.files.map(norm));
  const singles: T[] = [];
  const anchors = new Set(section.anchors);
  for (const v of videos) {
    const inside = section.folders.some((f) => isInFolder(v.path, f));
    const added = anchors.has(anchorOf(v));
    if (v.vclass === 'episode' && v.series) {
      if (inside || added) showKeys.add(v.series.toLowerCase());
    } else if (inside || added || files.has(norm(v.path))) singles.push(v);
  }
  return { showKeys, singles };
}

/**
 * Numbered runs with no episode number: "Show 01", "Show - 12", "Show Ep5" in one folder. When three or more of them
 * have different numbers they are episodes of that show. Pure: returns copies and leaves the input alone.
 */
import type { RenameFile } from './rename';
import { dePunctuate, findYear } from './parse-name';

/** A prefix ending in a non-separator, an optional "Ep", then one to three digits (so a four-digit year never fits). */
const RUN = /^(.*?[^\d\s._-])[\s._-]*(?:(?:episode|ep)[\s._-]*)?(\d{1,3})$/i;
const BRACKETS = /\[[^\]]*\]|\{[^}]*\}|\([^)]*\)/g;
const SEASON_DIR = /^(?:season|series)[\s._-]*(\d{1,2})$/i;

const dirsOf = (rel: string) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')).split('/') : []);
const stemOf = (rel: string) => {
  const base = rel.slice(rel.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
};

/** Season from the nearest "Season N" folder, otherwise 1. */
function seasonOf(rel: string): number {
  for (const d of dirsOf(rel).reverse()) {
    const m = SEASON_DIR.exec(d.trim());
    if (m) return Number(m[1]);
  }
  return 1;
}

/** The nearest folder that is not a "Season N" folder: the show, when the file itself only says "Episode 01". */
function folderShow(rel: string): string | null {
  for (const d of dirsOf(rel).reverse()) {
    const name = d.trim();
    if (name && !SEASON_DIR.test(name)) return name;
  }
  return null;
}

export function recogniseSequences(files: RenameFile[]): RenameFile[] {
  const out = files.map((f) => ({ ...f }));
  const runs = new Map<string, { show: string; items: { file: RenameFile; num: number }[] }>();
  for (const f of out) {
    if (f.kind !== 'video' || f.episode != null || f.year != null) continue;
    const stem = stemOf(f.rel);
    if (findYear(stem)) continue;
    const m = RUN.exec(stem.replace(BRACKETS, ' ').replace(/\s+/g, ' ').trim());
    if (!m) continue;
    const prefix = dePunctuate(m[1]);
    const show = /^(?:episode|ep)$/i.test(prefix) ? folderShow(f.rel) : prefix;
    if (!show) continue;
    const key = `${dirsOf(f.rel).join('/')}\u0000${show.toLowerCase()}`;
    const run = runs.get(key) ?? { show, items: [] };
    run.items.push({ file: f, num: Number(m[2]) });
    runs.set(key, run);
  }
  for (const run of runs.values()) {
    if (new Set(run.items.map((i) => i.num)).size < 3) continue;
    for (const { file, num } of run.items) {
      file.episode = num;
      file.show ??= run.show;
      file.season ??= seasonOf(file.rel);
    }
  }
  return out;
}

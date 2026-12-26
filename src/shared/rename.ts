/**
 * Bulk Rename: the contract shared by the planner (pure, below), the main process (scans and applies) and the screen.
 * A rename never moves a file out of its folder; moving into a layout is Clean Up's job (organise.ts).
 */
import type { MediaKind } from './types';
import { cleanStem, safeName } from './organise';
import { naturalCompare } from './natural-sort';
import { parseVideoName } from './parse-name';
import { extOf, kindOfExt } from './formats';
import { recogniseSequences } from './recognise';

export type RenameSort = 'name' | 'episode' | 'modified' | 'size' | 'duration';
export type RenameCase = 'keep' | 'lower' | 'upper' | 'title';

export interface RenameRules {
  /**
   * New name without extension. Tokens: {name} {clean} {title} {show} {season} {episode} {code} {year} {artist}
   * {album} {track} {disc} {n} {folder} {date} {height}. A number after a colon pads with zeros: {n:3}.
   * Text in <angle brackets> is dropped when any token inside it has no value: "{title}< ({year})>".
   */
  template: string;
  find: string;
  replace: string;
  regex: boolean;
  matchCase: boolean;
  caseMode: RenameCase;
  /** Order files are numbered in ({n}) and listed in. */
  sort: RenameSort;
  descending: boolean;
  start: number;
  step: number;
  /** Restart {n} in every folder. */
  numberPerFolder: boolean;
}

export const DEFAULT_RULES: RenameRules = {
  template: '{clean}', find: '', replace: '', regex: false, matchCase: false, caseMode: 'keep',
  sort: 'name', descending: false, start: 1, step: 1, numberPerFolder: true
};

export const RENAME_PRESETS: { id: string; label: string; rules: Partial<RenameRules> }[] = [
  { id: 'clean', label: 'Clean up names', rules: { template: '{clean}', sort: 'name' } },
  { id: 'episodes', label: 'TV episodes', rules: { template: '{show} - {code}< - {title}>', sort: 'episode' } },
  { id: 'movies', label: 'Movies', rules: { template: '{title}< ({year})>', sort: 'name' } },
  { id: 'music', label: 'Music tracks', rules: { template: '<{track:2} - >{title}', sort: 'episode' } },
  { id: 'number', label: 'Number in order', rules: { template: '{folder} {n:2}', sort: 'name' } }
];

/** What the planner knows about one library file. `rel` is relative to the library folder and always uses `/`. */
export interface RenameFile {
  rel: string;
  mediaId: number;
  kind: MediaKind;
  size: number;
  mtimeMs: number;
  title: string | null;
  show: string | null;
  season: number | null;
  episode: number | null;
  year: number | null;
  artist: string | null;
  album: string | null;
  trackNo: number | null;
  discNo: number | null;
  durationSec: number | null;
  height: number | null;
}

export interface RenameMove { from: string; to: string }

/** `same` = already has that name. `conflict` and `invalid` are never applied. `excluded` = unticked by the user. */
export type RenameStatus = 'rename' | 'same' | 'conflict' | 'invalid' | 'excluded';

export interface RenameEntry extends RenameMove {
  mediaId: number;
  status: RenameStatus;
  reason?: string;
  /** Subtitles, lyrics, artwork and .nfo files that travel with the file. */
  sidecars: RenameMove[];
  /** What the file was recognised as, for the preview, e.g. "The Wire · S02E05". */
  recognised: string;
}

export interface RenameRequest {
  rootId: number;
  /** Folder inside the library folder to work on; '' is the library folder itself. */
  dir: string;
  recursive: boolean;
  rules: RenameRules;
  /** `rel` paths the user unticked. */
  exclude: string[];
}

export interface RenamePlan {
  rootId: number;
  entries: RenameEntry[];
  counts: Record<RenameStatus, number>;
  /** Fingerprint of exactly what would be renamed. Apply refuses when it no longer matches the preview. */
  signature: string;
}

export interface RenameResult {
  /** True only when every file was renamed. */
  ok: boolean;
  renamed: number;
  batchId: string | null;
  errors: string[];
  /** True when something failed and every file was put back under its old name. */
  rolledBack: boolean;
}

export type RenameBatchState = 'running' | 'done' | 'undone' | 'rolled-back' | 'needs-attention';

export interface RenameBatchInfo { id: string; at: number; rootId: number; rootName: string; count: number; state: RenameBatchState }

// ---------------------------------------------------------------------------
// Planner (implemented below)

/** What the planner needs to know about the disk. */
export interface PlanContext {
  /** Every entry (file or folder) in the folders being renamed, tracked or not, as `rel` paths. */
  existing: { rel: string; isFile: boolean }[];
  /** Length of the library folder's absolute path, for the Windows 259-character limit. */
  rootPathLength: number;
}

const keyOf = (p: string) => p.normalize('NFC').toLowerCase();
const dirOf = (rel: string) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
const baseOf = (rel: string) => rel.slice(rel.lastIndexOf('/') + 1);
const joinRel = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const bytesOf = (s: string) => new TextEncoder().encode(s).length;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const padNum = (v: number, width: number) => {
  const digits = String(Math.abs(Math.trunc(v))).padStart(width, '0');
  return v < 0 ? `-${digits}` : digits;
};
const localDate = (ms: number) => {
  const d = new Date(ms);
  return `${padNum(d.getFullYear(), 4)}-${padNum(d.getMonth() + 1, 2)}-${padNum(d.getDate(), 2)}`;
};

const SIDECAR_EXTS = new Set(['srt', 'ass', 'ssa', 'vtt', 'sub', 'idx', 'sup', 'smi', 'lrc', 'nfo', 'jpg', 'jpeg', 'png', 'webp', 'tbn', 'xml', 'txt']);
/** "-thumb.jpg" and the other artwork suffixes media centres add to a file's name. */
const ART_TAIL = /^-(?:thumb|poster|fanart|banner|landscape|clearlogo|logo|backdrop)\./i;
const KNOWN_TOKENS = new Set(['name', 'clean', 'title', 'show', 'season', 'episode', 'code', 'year', 'artist', 'album', 'track', 'disc', 'n', 'folder', 'date', 'height']);
const DEFAULT_WIDTH: Record<string, number> = { season: 2, episode: 2, track: 1, disc: 1, n: 1 };
const MISSING: Record<string, string> = {
  title: 'No title', show: 'No show name', season: 'No season number', episode: 'No episode number', year: 'No year',
  artist: 'No artist', album: 'No album', track: 'No track number', disc: 'No disc number', folder: 'No folder name',
  height: 'No resolution', date: 'No date', name: 'No file name', clean: 'No file name', n: 'No number'
};
const SMALL_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'from', 'in', 'into', 'nor', 'of', 'off', 'on', 'or', 'over', 'so', 'the', 'to', 'up', 'via', 'vs', 'with', 'yet']);
/** `{token}` or `{token:3}`, as a whole. */
const TOKEN = /\{([A-Za-z]+)(?::(\d{1,2}))?\}/g;
/** A `<...>` group or a bare token, in template order. */
const PART = /<([^<>]*)>|\{([A-Za-z]+)(?::(\d{1,2}))?\}/g;

/** Plain statement of a bad template, or null. */
function templateError(template: string): string | null {
  for (const m of template.matchAll(TOKEN)) if (!KNOWN_TOKENS.has(m[1]!)) return `Unknown token {${m[1]}}`;
  return null;
}

function patternError(rules: RenameRules): string | null {
  if (!rules.find || !rules.regex) return null;
  try { new RegExp(rules.find); } catch { return 'That pattern is not valid'; }
  return null;
}

interface Facts { f: RenameFile; n: number; stem: string; episodeEnd: number | null }

/** The text a token stands for, or null when this file has no such value. */
function tokenValue({ f, n, stem, episodeEnd }: Facts, tok: string, width?: number): string | null {
  const show = f.show?.trim() || null;
  const title = f.title?.trim() || null;
  const usableTitle = title && !/^episode\s+\d+$/i.test(title) && title.toLowerCase() !== show?.toLowerCase() ? title : null;
  const num = (v: number | null, name: string) => (v == null ? null : padNum(v, width ?? DEFAULT_WIDTH[name] ?? 1));
  switch (tok) {
    case 'name': return stem || null;
    case 'clean': return cleanStem(stem) || null;
    case 'title': return usableTitle;
    case 'show': return show;
    case 'season': return num(f.season, 'season');
    case 'episode': return num(f.episode, 'episode');
    case 'code': return f.season == null || f.episode == null ? null
      : `S${padNum(f.season, 2)}E${padNum(f.episode, 2)}${episodeEnd != null && episodeEnd > f.episode ? `-E${padNum(episodeEnd, 2)}` : ''}`;
    case 'year': return f.year == null ? null : String(f.year);
    case 'artist': return f.artist?.trim() || null;
    case 'album': return f.album?.trim() || null;
    case 'track': return num(f.trackNo, 'track');
    case 'disc': return num(f.discNo, 'disc');
    case 'n': return padNum(n, width ?? 1);
    case 'folder': return dirOf(f.rel).split('/').pop() || null;
    case 'date': return Number.isFinite(f.mtimeMs) ? localDate(f.mtimeMs) : null;
    case 'height': return f.height ? `${f.height}p` : null;
    default: return null;
  }
}

/** Fills the template. A `<...>` group is dropped when a token inside it has no value; a bare token without one is an error. */
function renderTemplate(template: string, value: (tok: string, width?: number) => string | null, reasonOf: (tok: string) => string): { text: string } | { reason: string } {
  const state = { reason: '' };
  const text = template.replace(PART, (_all: string, group?: string, tok?: string, width?: string) => {
    if (group !== undefined) {
      const dropped = { on: false };
      const inner = group.replace(TOKEN, (_t: string, name: string, w?: string) => {
        const v = value(name, w ? Number(w) : undefined);
        if (v === null) dropped.on = true;
        return v ?? '';
      });
      return dropped.on ? '' : inner;
    }
    const v = value(tok ?? '', width ? Number(width) : undefined);
    if (v === null) {
      state.reason ||= reasonOf(tok ?? '');
      return '';
    }
    return v;
  });
  return state.reason ? { reason: state.reason } : { text };
}

function missingReason(f: RenameFile, tok: string): string {
  if (tok === 'code') return f.season == null ? 'No season number' : 'No episode number';
  return MISSING[tok] ?? 'Missing value';
}

/** Find and replace on the stem. Literal text never interprets `$`; a regex replacement may use `$1`. */
function makeReplacer(rules: RenameRules): (s: string) => string {
  if (!rules.find) return (s) => s;
  const re = new RegExp(rules.regex ? rules.find : escapeRe(rules.find), `g${rules.matchCase ? '' : 'i'}`);
  return rules.regex ? (s) => s.replace(re, rules.replace) : (s) => s.replace(re, () => rules.replace);
}

function applyCase(s: string, mode: RenameCase): string {
  if (mode === 'lower') return s.toLowerCase();
  if (mode === 'upper') return s.toUpperCase();
  if (mode !== 'title') return s;
  const words = s.split(' ');
  return words.map((w, i) => {
    // Codes (S01E02, 1080p), roman numerals and deliberate mixed case (JoJo, iPad) are left as they are.
    if (/\d/.test(w) || /^[IVX]+$/.test(w) || (/\p{Ll}/u.test(w) && /.\p{Lu}/u.test(w))) return w;
    const lower = w.toLowerCase();
    if (i > 0 && i < words.length - 1 && SMALL_WORDS.has(lower)) return lower;
    return lower.replace(/\p{L}/u, (c) => c.toUpperCase());
  }).join(' ');
}

/** The new stem (no extension) for one file, or the reason it cannot have one. */
function newStemFor(facts: Facts, rules: RenameRules, replace: (s: string) => string): { stem: string } | { reason: string } {
  const r = renderTemplate(rules.template, (tok, width) => tokenValue(facts, tok, width), (tok) => missingReason(facts.f, tok));
  if ('reason' in r) return r;
  const safe = safeName(applyCase(replace(r.text), rules.caseMode), '');
  return safe ? { stem: safe } : { reason: 'The new name is empty' };
}

/** A name or path that Windows cannot take. A path is only refused when this rename makes it longer. */
function lengthProblem(from: string, to: string, rootPathLength: number): string | null {
  if (bytesOf(baseOf(to)) > 255) return 'The new name is longer than 255 bytes';
  if (rootPathLength + 1 + to.length > 259 && to.length > from.length) return 'The new path is too long for Windows';
  return null;
}

/** What follows a media stem in a sidecar's name (".en.srt", "-thumb.jpg"), or null when the sidecar does not belong to it. */
function sidecarTail(base: string, stem: string): string | null {
  if (base.length <= stem.length || base.slice(0, stem.length).toLowerCase() !== stem.toLowerCase()) return null;
  const tail = base.slice(stem.length);
  return tail.startsWith('.') || ART_TAIL.test(tail) ? tail : null;
}

const cmpNum = (a: number | null, b: number | null) => (a == null ? (b == null ? 0 : 1) : b == null ? -1 : a - b);
const cmpText = (a: string | null, b: string | null) => (a ? (b ? naturalCompare(a, b) : -1) : b ? 1 : 0);
const byRel = (a: RenameFile, b: RenameFile) => naturalCompare(a.rel, b.rel) || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0);
const SORTS: Record<RenameSort, (a: RenameFile, b: RenameFile) => number> = {
  name: byRel,
  episode: (a, b) => cmpText(a.show, b.show) || cmpNum(a.season, b.season) || cmpNum(a.episode, b.episode)
    || cmpNum(a.discNo, b.discNo) || cmpNum(a.trackNo, b.trackNo) || byRel(a, b),
  modified: (a, b) => a.mtimeMs - b.mtimeMs || byRel(a, b),
  size: (a, b) => a.size - b.size || byRel(a, b),
  duration: (a, b) => cmpNum(a.durationSec, b.durationSec) || byRel(a, b)
};

function orderFiles(files: RenameFile[], rules: RenameRules): RenameFile[] {
  const list = [...files].sort(SORTS[rules.sort]);
  return rules.descending ? list.reverse() : list;
}

/** `{n}` values: counted in list order, skipping excluded files, restarting per folder when asked. */
function numberFiles(ordered: RenameFile[], rules: RenameRules, excluded: Set<string>): Map<string, number> {
  const out = new Map<string, number>();
  const seen = new Map<string, number>();
  for (const f of ordered) {
    if (excluded.has(f.rel)) continue;
    const group = rules.numberPerFolder ? dirOf(f.rel) : '';
    const i = seen.get(group) ?? 0;
    seen.set(group, i + 1);
    out.set(f.rel, rules.start + i * rules.step);
  }
  return out;
}

/** Short label for the preview: "The Wire · S02E05", "Dune (2024)", "Artist · track 3", or the kind. */
function recognisedLabel(f: RenameFile): string {
  if (f.kind === 'video' && f.show && f.episode != null) return `${f.show} · ${f.season != null ? `S${padNum(f.season, 2)}` : ''}E${padNum(f.episode, 2)}`;
  if (f.kind === 'audio' && f.artist) return f.trackNo != null ? `${f.artist} · track ${f.trackNo}` : f.artist;
  if (f.title && (f.kind === 'video' || f.kind === 'audio')) return f.year != null ? `${f.title} (${f.year})` : f.title;
  return f.kind;
}

/** FNV-1a: a short, stable fingerprint of the renames. */
function fingerprint(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

function entryFor(f: RenameFile, status: RenameStatus, to: string, sidecars: RenameMove[], reason?: string): RenameEntry {
  return { mediaId: f.mediaId, from: f.rel, to, status, ...(reason ? { reason } : {}), sidecars, recognised: recognisedLabel(f) };
}

function summarise(rootId: number, entries: RenameEntry[]): RenamePlan {
  const counts: Record<RenameStatus, number> = { rename: 0, same: 0, conflict: 0, invalid: 0, excluded: 0 };
  for (const e of entries) counts[e.status]++;
  const moves = entries.filter((e) => e.status === 'rename')
    .flatMap((e) => [{ from: e.from, to: e.to }, ...e.sidecars])
    .map((m) => `${m.from}\u0000${m.to}`)
    .sort();
  return { rootId, entries, counts, signature: `${moves.length}-${fingerprint(moves.join('\n'))}` };
}

interface Draft { f: RenameFile; status: RenameStatus | 'pending'; to: string; stem: string; newStem: string; reason?: string }

/**
 * Plans renames for the files in scope. Nothing here touches the disk. An entry is 'rename' only when its own name and
 * every sidecar name is free once the other renames have happened: never an existing name, never another file's target.
 */
export function buildRenamePlan(files: RenameFile[], req: RenameRequest, ctx: PlanContext): RenamePlan {
  const { rules } = req;
  const ordered = orderFiles(recogniseSequences(files), rules);
  const fatal = templateError(rules.template) ?? patternError(rules);
  if (fatal) return summarise(req.rootId, ordered.map((f) => entryFor(f, 'invalid', f.rel, [], fatal)));

  const excluded = new Set(req.exclude);
  const numbers = numberFiles(ordered, rules, excluded);
  const replace = makeReplacer(rules);
  const drafts: Draft[] = ordered.map((f): Draft => {
    const base = baseOf(f.rel);
    const dot = base.lastIndexOf('.');
    const ext = dot > 0 ? base.slice(dot) : '';
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const d: Draft = { f, status: 'pending', to: f.rel, stem, newStem: stem };
    if (excluded.has(f.rel)) return { ...d, status: 'excluded' };
    const dirs = dirOf(f.rel) ? dirOf(f.rel).split('/').reverse() : [];
    const episodeEnd = f.episode != null ? parseVideoName(stem, dirs).episodeEnd : null;
    const named = newStemFor({ f, n: numbers.get(f.rel) ?? 0, stem, episodeEnd }, rules, replace);
    if ('reason' in named) return { ...d, status: 'invalid', reason: named.reason };
    const to = joinRel(dirOf(f.rel), named.stem + ext);
    if (to === f.rel) return { ...d, status: 'same', newStem: named.stem };
    const problem = lengthProblem(f.rel, to, ctx.rootPathLength);
    return problem ? { ...d, status: 'invalid', to, newStem: named.stem, reason: problem } : { ...d, to, newStem: named.stem };
  });

  // Sidecars belong to the longest media stem they match. Several files sharing that stem move their sidecars only
  // when all of them are renamed to one new stem; the sidecar then goes with the first of them.
  const scope = new Set(files.map((f) => f.rel));
  const byDir = new Map<string, Draft[]>();
  for (const d of drafts) byDir.set(dirOf(d.f.rel), [...(byDir.get(dirOf(d.f.rel)) ?? []), d]);
  const moves = new Map<Draft, RenameMove[]>();
  // Media the library has not indexed yet still owns its sidecars: "Show 1.5.srt" must not follow "Show 1.mkv".
  const unindexed = ctx.existing
    .filter((e) => e.isFile && !scope.has(e.rel) && ['video', 'audio'].includes(kindOfExt(extOf(e.rel)) ?? ''))
    .map((e) => ({ dir: dirOf(e.rel), stem: baseOf(e.rel).replace(/\.[^.]+$/, '') }));
  for (const e of ctx.existing) {
    const base = baseOf(e.rel);
    const dot = base.lastIndexOf('.');
    const siblings = e.isFile && !scope.has(e.rel) && dot > 0 && SIDECAR_EXTS.has(base.slice(dot + 1).toLowerCase())
      ? byDir.get(dirOf(e.rel))
      : undefined;
    if (!siblings) continue;
    let longest = -1;
    let owners: Draft[] = [];
    for (const d of siblings) {
      if (sidecarTail(base, d.stem) === null) continue;
      if (d.stem.length > longest) { longest = d.stem.length; owners = []; }
      if (d.stem.length === longest) owners.push(d);
    }
    if (unindexed.some((u) => u.dir === dirOf(e.rel) && u.stem.length > longest && sidecarTail(base, u.stem) !== null)) continue;
    const sameNewStem = new Set(owners.map((d) => keyOf(d.newStem))).size === 1;
    if (!owners.length || !sameNewStem || !owners.every((d) => d.status === 'pending')) continue;
    const owner = owners[0];
    const to = joinRel(dirOf(e.rel), owner.newStem + base.slice(longest));
    if (to === e.rel) continue;
    if (lengthProblem(e.rel, to, ctx.rootPathLength)) {
      owner.status = 'invalid';
      owner.reason = 'A subtitle or artwork file would be too long';
      moves.delete(owner);
      continue;
    }
    moves.set(owner, [...(moves.get(owner) ?? []), { from: e.rel, to }]);
  }

  // Conflicts run to a fixed point: once an entry drops out it stays where it is, so whatever was waiting on its
  // name must conflict too. Two entries on one name both conflict; a name held by a file that stays put conflicts.
  // Keys are worked out once. Two paths on disk can share a key only on a case-sensitive file system; then a name is
  // free only when every one of them is moving away, so occupants and movers are counted per key.
  const count = (m: Map<string, number>, k: string) => m.get(k) ?? 0;
  const bump = (m: Map<string, number>, k: string) => m.set(k, count(m, k) + 1);
  const onDisk = new Map<string, number>();
  for (const e of ctx.existing) bump(onDisk, keyOf(e.rel));
  const live = new Map<Draft, { from: string[]; to: string[] }>();
  for (const d of drafts) {
    if (d.status !== 'pending') continue;
    const own = moves.get(d) ?? [];
    live.set(d, { from: [keyOf(d.f.rel), ...own.map((m) => keyOf(m.from))], to: [d.to, ...own.map((m) => m.to)].map(keyOf) });
  }
  const reasons = new Map<Draft, string>();
  for (let changed = true; changed;) {
    changed = false;
    const moving = new Map<string, number>();
    const claims = new Map<string, number>();
    for (const { from, to } of live.values()) {
      for (const k of from) bump(moving, k);
      for (const k of to) bump(claims, k);
    }
    for (const [d, { to }] of [...live]) {
      const clash = to.find((k) => count(claims, k) > 1 || count(onDisk, k) > count(moving, k));
      if (clash === undefined) continue;
      reasons.set(d, count(claims, clash) > 1 ? 'Another file would get this name' : 'A file with this name already exists');
      live.delete(d);
      changed = true;
    }
  }

  const entries = drafts.map((d) => {
    const f = d.f;
    if (d.status === 'excluded') return entryFor(f, 'excluded', f.rel, []);
    if (d.status === 'same') return entryFor(f, 'same', f.rel, []);
    if (d.status === 'invalid') return entryFor(f, 'invalid', d.to, [], d.reason);
    if (live.has(d)) return entryFor(f, 'rename', d.to, moves.get(d) ?? []);
    return entryFor(f, 'conflict', d.to, [], reasons.get(d));
  });
  return summarise(req.rootId, entries);
}

import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, unlinkSync, writeSync, type BigIntStats } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { RenameBatchInfo, RenameBatchState } from '@shared/rename';
import { fsyncDir, writeJsonAtomic } from '../files/atomic';
import { lstatOrNull, nodeFs, pathKey, safeMove, sameFile, SimulatedCrash, type FsIo } from '../files/safe-move';

/** A file to rename, with absolute paths. `size` and `mtimeMs` are what the caller saw; the batch refuses to run if they changed. */
export interface FileMove {
  from: string;
  to: string;
  size: number;
  mtimeMs: number;
  /** Given back unchanged, so the caller can find its library row again. */
  mediaId?: number;
}

export interface BatchMeta {
  rootId: number;
  rootName: string;
  /** The library folder. Every file stays in its own folder, inside this one. */
  rootPath: string;
  /** Set on the batch that undoes another one. Such batches stay out of the history. */
  undoOf?: string;
}

/** `moved` = the file is at its new name, `original` = at its old one, `unknown` = neither, so it needs a human. */
export type MoveStatus = 'moved' | 'original' | 'unknown';
export interface MoveResult extends FileMove { status: MoveStatus }

export interface BatchOutcome {
  /** Null when the batch was refused before anything was journaled. */
  id: string | null;
  state: 'done' | 'rolled-back' | 'needs-attention' | 'refused';
  moves: MoveResult[];
  errors: string[];
}

export interface UndoOutcome extends BatchOutcome {
  original: string;
  rootId: number;
  /** Files left where they are, with the reason: they are gone or have changed since the rename. */
  skipped: { from: string; reason: string }[];
  /** True only when every file is back under its old name. */
  undone: boolean;
}

export interface RecoverReport {
  id: string;
  rootId: number | null;
  rootName: string;
  state: 'rolled-back' | 'needs-attention' | 'waiting' | 'unreadable';
  moves: MoveResult[];
  /** Why files could not be put back (needs-attention only). */
  stuck: string[];
}

export interface BatchOptions {
  /** File system calls, injectable so tests can fail or stop at any one of them. */
  io?: FsIo;
  /** Called at the journal points. Throwing SimulatedCrash here stands in for the process dying at that point. */
  hook?: (point: 'journaled' | 'step', index: number) => void;
}

/** What identifies a file on disk. Recovery trusts nothing else: a name alone proves nothing. */
interface Ident { size: number; mtimeMs: number; ino: string; dev: string }

/** One rename on disk: `from` to `to`, with the identity the file had when the batch was planned. */
interface JMove extends Ident { from: string; to: string; mediaId?: number }

interface Journal {
  id: string;
  at: number;
  state: RenameBatchState;
  rootId: number;
  rootName: string;
  rootPath: string;
  undoOf?: string;
  /** The renames the user asked for, with their final names. */
  moves: JMove[];
  /** The order the renames run in, including temporary names that break loops. Recovery works from this list. */
  steps: JMove[];
}

const MAX_FINISHED = 20;
/** Modification times are compared with this slack, the same as the planner's preview check. */
const MTIME_TOLERANCE_MS = 2;
const ID = /^[a-z0-9-]+$/;
const STATES = new Set<string>(['running', 'done', 'undone', 'rolled-back', 'needs-attention']);

const name = (p: string) => basename(p);
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const mtimeOf = (st: BigIntStats) => Number(st.mtimeNs) / 1e6;
const identOf = (st: BigIntStats): Ident => ({ size: Number(st.size), mtimeMs: mtimeOf(st), ino: st.ino.toString(), dev: st.dev.toString() });
const caseOnly = (from: string, to: string) => from !== to && pathKey(from) === pathKey(to);
const newId = () => `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
const refused = (errors: string[]): BatchOutcome => ({ id: null, state: 'refused', moves: [], errors });

/** Whether an entry on disk is the file `id` describes. Zero inode numbers (file systems without ids) fall back to size and time. */
function matches(st: BigIntStats, id: Ident): boolean {
  return st.isFile()
    && Number(st.size) === id.size
    && Math.abs(mtimeOf(st) - id.mtimeMs) <= MTIME_TOLERANCE_MS
    && (id.ino === '0' || (st.ino.toString() === id.ino && st.dev.toString() === id.dev));
}

/** Folder listings, read once per check. Only valid while nothing in those folders is changing. */
class Listing {
  private dirs = new Map<string, Set<string>>();
  has(dir: string, base: string): boolean {
    let set = this.dirs.get(dir);
    if (!set) {
      set = new Set(readdirSync(dir).map((n) => n.normalize('NFC')));
      this.dirs.set(dir, set);
    }
    return set.has(base.normalize('NFC'));
  }
}

type Entry = BigIntStats | 'absent' | 'unknown';

/**
 * What is at `path`. `exact` also needs the name to be listed in its folder: a case-insensitive disk makes lstat find
 * either spelling, and a case-only rename has to know which spelling is really there.
 */
function entryAt(path: string, exact: boolean, io: FsIo, listing = new Listing()): Entry {
  let st: BigIntStats | null;
  try {
    st = lstatOrNull(path, io);
  } catch {
    return 'unknown';
  }
  if (!st) return 'absent';
  if (exact) {
    try {
      if (!listing.has(dirname(path), basename(path))) return 'absent';
    } catch {
      return 'unknown';
    }
  }
  return st;
}

function holds(path: string, id: Ident, exact: boolean, io: FsIo, listing?: Listing): boolean {
  const e = entryAt(path, exact, io, listing);
  return typeof e !== 'string' && matches(e, id);
}

function statusOf(m: JMove, io: FsIo, listing?: Listing): MoveStatus {
  const exact = caseOnly(m.from, m.to);
  if (holds(m.to, m, exact, io, listing)) return 'moved';
  if (holds(m.from, m, exact, io, listing)) return 'original';
  return 'unknown';
}

/** The longest prefix of `s` that fits in `max` UTF-8 bytes, cut between characters. */
function truncateBytes(s: string, max: number): string {
  let out = '';
  let used = 0;
  for (const ch of s) {
    const b = Buffer.byteLength(ch);
    if (used + b > max) break;
    out += ch;
    used += b;
  }
  return out;
}

interface Checked { move: FileMove; ident: Ident; exact: boolean }

/**
 * Everything that can be verified before the first rename. Nothing is changed here. Each target must be free, or be the
 * spot of another file in this batch that moves away first, or be the file's own name in another case.
 */
function preflight(moves: FileMove[], rootPath: string, io: FsIo): { items: Checked[]; errors: string[] } {
  if (moves.length === 0) return { items: [], errors: ['There is nothing to rename.'] };
  const errors: string[] = [];
  const base = rootPath.endsWith(sep) ? rootPath : rootPath + sep;
  const inside = (p: string) => isAbsolute(p) && resolve(p) === p && p.startsWith(base);
  for (const m of moves) {
    if (!inside(m.from) || !inside(m.to)) errors.push(`${name(m.from)}: the paths must be inside the library folder`);
    else if (dirname(m.from) !== dirname(m.to)) errors.push(`${name(m.from)}: a rename stays in its own folder`);
    else if (m.from === m.to) errors.push(`${name(m.from)}: the name would not change`);
    else if (Buffer.byteLength(name(m.to)) > 255) errors.push(`${name(m.to)}: the name is too long`);
  }
  if (errors.length) return { items: [], errors };

  // Names are compared the way Windows and macOS compare them, which is also the stricter choice on Linux.
  const fromIndex = new Map<string, number>();
  const toKeys = new Set<string>();
  moves.forEach((m, i) => {
    if (fromIndex.has(pathKey(m.from))) errors.push(`${name(m.from)} is listed twice`);
    fromIndex.set(pathKey(m.from), i);
    if (toKeys.has(pathKey(m.to))) errors.push(`two files would both be called ${name(m.to)}`);
    toKeys.add(pathKey(m.to));
  });
  if (errors.length) return { items: [], errors };

  const listing = new Listing();
  const stats: BigIntStats[] = [];
  moves.forEach((m, i) => {
    let st: BigIntStats | null;
    try {
      st = lstatOrNull(m.from, io);
    } catch (err) {
      errors.push(`${name(m.from)}: ${message(err)}`);
      return;
    }
    if (!st) return void errors.push(`${name(m.from)} is gone`);
    if (!st.isFile()) return void errors.push(`${name(m.from)} is not a regular file`);
    if (Number(st.size) !== m.size || Math.abs(mtimeOf(st) - m.mtimeMs) > MTIME_TOLERANCE_MS) return void errors.push(`${name(m.from)} changed since the preview`);
    if (caseOnly(m.from, m.to) && !listing.has(dirname(m.from), name(m.from))) return void errors.push(`${name(m.from)} is not there under that exact name`);
    stats[i] = st;
  });
  if (errors.length) return { items: [], errors };

  // Two names for one file would leave recovery guessing which name was which.
  const seen = new Map<string, string>();
  moves.forEach((m, i) => {
    const st = stats[i]!;
    if (st.ino === 0n) return;
    const k = `${st.dev}:${st.ino}`;
    if (seen.has(k)) errors.push(`${name(m.from)} and ${name(seen.get(k)!)} are the same file`);
    else seen.set(k, m.from);
  });
  if (errors.length) return { items: [], errors };

  moves.forEach((m, i) => {
    let t: BigIntStats | null;
    try {
      t = lstatOrNull(m.to, io);
    } catch (err) {
      return void errors.push(`${name(m.to)}: ${message(err)}`);
    }
    if (!t) return;
    const own = caseOnly(m.from, m.to) && sameFile(t, stats[i]!);
    const j = fromIndex.get(pathKey(m.to));
    const movesAway = j !== undefined && j !== i && sameFile(t, stats[j]!);
    if (!own && !movesAway) errors.push(`${name(m.to)} already exists`);
  });
  if (errors.length) return { items: [], errors };
  return { items: moves.map((move, i) => ({ move, ident: identOf(stats[i]!), exact: caseOnly(move.from, move.to) })), errors };
}

/** A free name beside `from` for a rename that has to wait. The batch id keeps it clear of other batches; the extension stays. */
function tempName(from: string, id: string, n: number, taken: Set<string>, io: FsIo): string {
  const base = basename(from);
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot) : '';
  const stem = dot > 0 ? base.slice(0, dot) : base;
  for (let k = n; ; k++) {
    const suffix = ` (renaming ${id}-${k})`;
    const candidate = join(dirname(from), truncateBytes(stem, 255 - Buffer.byteLength(suffix + ext)) + suffix + ext);
    if (!taken.has(pathKey(candidate)) && lstatOrNull(candidate, io) === null) return candidate;
  }
}

/**
 * The order renames run in. A file can only take a name once the file holding it has moved away, so chains run from the
 * end. A loop (a swap, or longer) has no first move, so one file is parked under a temporary name to break it.
 */
function orderSteps(items: Checked[], id: string, io: FsIo): JMove[] {
  interface Pending { from: string; to: string; ident: Ident; mediaId?: number }
  const pending: Pending[] = items.map((c) => ({ from: c.move.from, to: c.move.to, ident: c.ident, mediaId: c.move.mediaId }));
  const byFrom = new Map<string, Pending>(pending.map((p) => [pathKey(p.from), p]));
  const taken = new Set<string>(pending.map((p) => pathKey(p.to)));
  /** The rename still waiting on this one: the file that holds the name `p` is going to. */
  const blocker = (p: Pending): Pending | undefined => {
    const q = byFrom.get(pathKey(p.to));
    return q && q !== p ? q : undefined;
  };
  const steps: JMove[] = [];
  let parked = 0;
  while (pending.length) {
    const idx = pending.findIndex((p) => !blocker(p));
    if (idx >= 0) {
      const [p] = pending.splice(idx, 1) as [Pending];
      byFrom.delete(pathKey(p.from));
      steps.push({ from: p.from, to: p.to, ...p.ident });
      continue;
    }
    // Every rename waits on another. Follow the waits until one repeats: that one is on the loop.
    let cur = pending[0]!;
    const seen = new Set<Pending>();
    while (!seen.has(cur)) {
      seen.add(cur);
      cur = blocker(cur)!;
    }
    const tmp = tempName(cur.from, id, parked++, taken, io);
    byFrom.delete(pathKey(cur.from));
    steps.push({ from: cur.from, to: tmp, ...cur.ident });
    cur.from = tmp;
    byFrom.set(pathKey(tmp), cur);
    taken.add(pathKey(tmp));
  }
  return steps;
}

/**
 * Puts one step back, judged only by what the file is: the step's names, size, time and inode. Returns why the file could
 * not be put back, or null when it is where it belongs. Nothing whose identity does not match is ever moved.
 */
function undoStep(s: JMove, io: FsIo): string | null {
  const exact = caseOnly(s.from, s.to);
  const f = entryAt(s.from, exact, io);
  const t = entryAt(s.to, exact, io);
  if (f === 'unknown' || t === 'unknown') return `${name(s.from)} could not be checked`;
  const fromIs = typeof f !== 'string' && matches(f, s);
  const toIs = typeof t !== 'string' && matches(t, s);
  if (fromIs && toIs) {
    // Both names hold the file: a link was made but not yet unlinked. Drop the new name, only because the old one is verifiably the same entry.
    if (!sameFile(f as BigIntStats, t as BigIntStats)) return `${name(s.from)} and ${name(s.to)} both hold a file`;
    try {
      io.unlinkSync(s.to);
      return null;
    } catch (err) {
      if (err instanceof SimulatedCrash) throw err;
      return `${name(s.to)} could not be removed: ${message(err)}`;
    }
  }
  if (fromIs) {
    // A stop between claiming a name and renaming onto it leaves an empty file there. It holds nothing.
    if (s.ino === '0' && s.size > 0 && typeof t !== 'string' && t.isFile() && t.size === 0n) {
      try {
        io.unlinkSync(s.to);
      } catch (err) {
        if (err instanceof SimulatedCrash) throw err;
      }
    }
    return null; // never moved, or already back
  }
  if (toIs) {
    if (f !== 'absent') return `${name(s.from)} is taken by another file`;
    try {
      safeMove(s.to, s.from, io);
      return null;
    } catch (err) {
      if (err instanceof SimulatedCrash) throw err;
      return `${name(s.to)} could not be moved back: ${message(err)}`;
    }
  }
  return `${name(s.to)} is missing or has changed, so ${name(s.from)} could not be put back`;
}

/**
 * Puts steps back, last first, and returns the reasons for anything that could not be. Only steps up to `last` are
 * checked: the highest one that may have begun. A later step has not started, and its temporary `from` name may not
 * exist yet, so judging it would report files that are fine.
 */
function rollbackSteps(steps: JMove[], last: number, io: FsIo): string[] {
  const stuck: string[] = [];
  for (let i = Math.min(last, steps.length - 1); i >= 0; i--) {
    let why: string | null;
    try {
      why = undoStep(steps[i]!, io);
    } catch (err) {
      if (err instanceof SimulatedCrash) throw err;
      why = message(err);
    }
    if (why) stuck.push(why);
  }
  return stuck;
}

const isMove = (m: unknown): boolean => {
  if (typeof m !== 'object' || m === null) return false;
  const x = m as JMove;
  return typeof x.from === 'string' && typeof x.to === 'string' && typeof x.size === 'number' && typeof x.mtimeMs === 'number' && typeof x.ino === 'string' && typeof x.dev === 'string';
};

function isJournal(v: unknown): v is Journal {
  if (typeof v !== 'object' || v === null) return false;
  const j = v as Journal;
  return typeof j.id === 'string' && ID.test(j.id) && typeof j.at === 'number' && STATES.has(j.state)
    && typeof j.rootId === 'number' && typeof j.rootName === 'string' && typeof j.rootPath === 'string'
    && Array.isArray(j.moves) && j.moves.every(isMove) && Array.isArray(j.steps) && j.steps.every(isMove);
}

function reachable(root: string): boolean {
  try {
    return statSync(root).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Renames many files as one all-or-nothing batch, journaled on disk. The journal is written before the first rename and
 * marked done only at the end, so an interruption at any point can be rolled back by recover(). A batch is never half
 * applied: if anything fails, or the process dies, every file goes back under its old name.
 */
export class BatchStore {
  private readonly io: FsIo;

  constructor(readonly dir: string, private readonly opts: BatchOptions = {}) {
    this.io = opts.io ?? nodeFs;
  }

  run(meta: BatchMeta, moves: FileMove[]): BatchOutcome {
    let checked: { items: Checked[]; errors: string[] };
    try {
      checked = preflight(moves, meta.rootPath, this.io);
    } catch (err) {
      return refused([message(err)]);
    }
    if (checked.errors.length) return refused(checked.errors);

    const id = newId();
    let steps: JMove[];
    try {
      steps = orderSteps(checked.items, id, this.io);
    } catch (err) {
      return refused([`Could not plan the order of the renames: ${message(err)}`]);
    }
    const journal: Journal = {
      id, at: Date.now(), state: 'running', rootId: meta.rootId, rootName: meta.rootName, rootPath: meta.rootPath,
      ...(meta.undoOf ? { undoOf: meta.undoOf } : {}),
      moves: checked.items.map((c) => ({ from: c.move.from, to: c.move.to, mediaId: c.move.mediaId, ...c.ident })),
      steps
    };
    // exFAT and FAT give a file a new id when it is renamed, so there the id cannot be part of its identity.
    const stable = new Map<string, boolean>();
    for (const m of [...journal.moves, ...journal.steps]) {
      const dir = dirname(m.from);
      if (!stable.has(dir)) stable.set(dir, this.io.hardLinks?.(dir) ?? true);
      if (!stable.get(dir)) m.ino = m.dev = '0';
    }
    // Write-ahead: the whole plan is on disk before the first rename, so an interruption can always be put back.
    try {
      this.write(journal);
    } catch (err) {
      return refused([`Could not write the rename journal, so nothing was changed: ${message(err)}`]);
    }
    this.opts.hook?.('journaled', -1);

    const errors: string[] = [];
    // How many steps have begun, and how many have finished (logged). The rollback needs only the first.
    let begun = 0;
    try {
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i]!;
        if (!holds(s.from, s, caseOnly(s.from, s.to), this.io)) throw new Error(`${name(s.from)} changed during the rename`);
        begun = i + 1;
        safeMove(s.from, s.to, this.io);
        this.logStep(id, i);
        this.opts.hook?.('step', i);
      }
      // The commit point: once this is written the batch is finished and is never rolled back.
      journal.state = 'done';
      this.write(journal);
      this.prune();
      return this.outcome(journal, 'done', []);
    } catch (err) {
      if (err instanceof SimulatedCrash) throw err;
      errors.push(message(err));
    }

    // Failed before the commit point: put every file back under its old name.
    const stuck = rollbackSteps(steps, begun - 1, this.io);
    journal.state = stuck.length ? 'needs-attention' : 'rolled-back';
    try {
      this.write(journal);
    } catch (err) {
      errors.push(`The journal could not record the rollback (${message(err)}). It will be finished the next time the app starts.`);
    }
    errors.push(...stuck);
    this.prune();
    return this.outcome(journal, journal.state, errors);
  }

  /** Finished and unfinished batches that are not undo batches, newest first. */
  list(): RenameBatchInfo[] {
    const out: RenameBatchInfo[] = [];
    for (const id of this.ids()) {
      const j = this.read(id);
      if (!j || j === 'corrupt' || j.undoOf) continue;
      out.push({ id: j.id, at: j.at, rootId: j.rootId, rootName: j.rootName, count: j.moves.length, state: j.state });
    }
    return out.sort((a, b) => b.at - a.at);
  }

  /**
   * Moves a finished batch's files back to their old names, as a journaled batch of its own. Files that are gone or have
   * changed are left where they are. The original is marked undone only when every file came back.
   */
  undo(id: string): UndoOutcome {
    const j = this.read(id);
    if (!j || j === 'corrupt' || j.undoOf) throw new Error('That rename is no longer in the history.');
    if (j.state === 'undone') throw new Error('That rename was already undone.');
    if (j.state === 'running') throw new Error('That rename has not finished yet.');
    if (j.state === 'rolled-back') throw new Error('Nothing from that rename was kept, so there is nothing to undo.');

    const io = this.io;
    const listing = new Listing();
    const skipped: { from: string; reason: string }[] = [];
    let back = 0;
    // Undo moves: `from` is where the file is now, `to` is its old name.
    let cands: JMove[] = [];
    for (const m of j.moves) {
      const exact = caseOnly(m.from, m.to);
      if (holds(m.to, m, exact, io, listing)) cands.push({ from: m.to, to: m.from, size: m.size, mtimeMs: m.mtimeMs, ino: m.ino, dev: m.dev, mediaId: m.mediaId });
      else if (holds(m.from, m, exact, io, listing)) back++;
      else skipped.push({ from: m.to, reason: `${name(m.to)} is gone or has changed since the rename` });
    }
    // A file can only go back onto its old name once whatever holds that name has moved away too. Otherwise it stays put.
    for (let changed = true; changed; ) {
      changed = false;
      for (const c of cands) {
        const exact = caseOnly(c.from, c.to);
        const occ = entryAt(c.to, exact, io, listing);
        if (occ === 'absent') continue;
        const freed = typeof occ !== 'string'
          && (cands.some((d) => d !== c && pathKey(d.from) === pathKey(c.to) && matches(occ, d)) || (exact && matches(occ, c)));
        if (freed) continue;
        cands = cands.filter((d) => d !== c);
        skipped.push({ from: c.from, reason: `${name(c.to)} is taken by another file` });
        changed = true;
        break;
      }
    }

    if (cands.length === 0) {
      const undone = back === j.moves.length;
      if (undone) this.mark(j, 'undone');
      return { id: null, state: undone ? 'done' : 'refused', moves: [], errors: skipped.map((s) => s.reason), original: j.id, rootId: j.rootId, skipped, undone };
    }
    const out = this.run({ rootId: j.rootId, rootName: j.rootName, rootPath: j.rootPath, undoOf: j.id }, cands.map((c) => ({ from: c.from, to: c.to, size: c.size, mtimeMs: c.mtimeMs, mediaId: c.mediaId })));
    const undone = out.state === 'done' && skipped.length === 0;
    if (undone) this.mark(j, 'undone');
    return { ...out, errors: [...skipped.map((s) => s.reason), ...out.errors], original: j.id, rootId: j.rootId, skipped, undone };
  }

  /**
   * Finishes what an interruption left behind: every batch still marked running is rolled back, identity by identity.
   * A batch whose folder is not reachable is left for the next start.
   */
  recover(): RecoverReport[] {
    const reports: RecoverReport[] = [];
    this.removeStrayTemps();
    for (const id of this.ids()) {
      const j = this.read(id);
      if (!j) continue;
      if (j === 'corrupt') {
        reports.push({ id, rootId: null, rootName: '', state: 'unreadable', moves: [], stuck: [] });
        continue;
      }
      if (j.state !== 'running') continue;
      if (!reachable(j.rootPath)) {
        reports.push({ id: j.id, rootId: j.rootId, rootName: j.rootName, state: 'waiting', moves: [], stuck: [] });
        continue;
      }
      // The step after the last logged one may have begun before the crash, so it is checked too.
      const stuck = rollbackSteps(j.steps, this.loggedSteps(j.id), this.io);
      const state: 'rolled-back' | 'needs-attention' = stuck.length ? 'needs-attention' : 'rolled-back';
      j.state = state;
      try {
        this.write(j);
      } catch {
        /* the rollback can be repeated safely, so the next start simply does it again */
      }
      reports.push({ id: j.id, rootId: j.rootId, rootName: j.rootName, state, moves: this.outcome(j, state, []).moves, stuck });
    }
    this.prune();
    return reports;
  }

  private outcome(j: Journal, state: BatchOutcome['state'], errors: string[]): BatchOutcome {
    const listing = new Listing();
    const moves = j.moves.map((m) => ({ from: m.from, to: m.to, size: m.size, mtimeMs: m.mtimeMs, mediaId: m.mediaId, status: statusOf(m, this.io, listing) }));
    return { id: j.id, state, moves, errors };
  }

  private write(j: Journal): void {
    mkdirSync(this.dir, { recursive: true });
    writeJsonAtomic(this.file(j.id), j);
  }

  private mark(j: Journal, state: RenameBatchState): void {
    j.state = state;
    try {
      this.write(j);
    } catch {
      /* the files are already where they belong; the next undo finds that out and records it */
    }
  }

  /** One line per finished step, flushed to disk. Recovery does not depend on it; it shows how far a batch got. */
  private logStep(id: string, i: number): void {
    const file = this.logFile(id);
    const fresh = !existsSync(file);
    const fd = openSync(file, 'a');
    try {
      const line = Buffer.from(`${i}\n`);
      for (let off = 0; off < line.length; ) off += writeSync(fd, line, off, line.length - off);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (fresh) fsyncDir(this.dir);
  }

  /**
   * How many steps the log shows as finished: lines 0, 1, 2… in order. Only newline-terminated lines count, so a line
   * torn by a crash is never taken for a finished step.
   */
  private loggedSteps(id: string): number {
    let text: string;
    try {
      text = readFileSync(this.logFile(id), 'utf8');
    } catch {
      return 0;
    }
    const lines = text.split('\n').slice(0, -1);
    let n = 0;
    while (n < lines.length && lines[n] === String(n)) n++;
    return n;
  }

  private read(id: string): Journal | null | 'corrupt' {
    if (!ID.test(id)) return null;
    let text: string;
    try {
      text = readFileSync(this.file(id), 'utf8');
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'corrupt';
    }
    try {
      const v = JSON.parse(text) as unknown;
      return isJournal(v) ? v : 'corrupt';
    } catch {
      return 'corrupt';
    }
  }

  private ids(): string[] {
    try {
      return readdirSync(this.dir).filter((f) => f.endsWith('.json') && ID.test(f.slice(0, -5))).map((f) => f.slice(0, -5));
    } catch {
      return [];
    }
  }

  /** Removes the temporary files an interrupted journal write left. Only our own random names qualify. */
  private removeStrayTemps(): void {
    if (!existsSync(this.dir)) return;
    for (const f of readdirSync(this.dir)) {
      if (!/\.json\.tmp-[0-9a-f]{8}$/.test(f)) continue;
      try {
        unlinkSync(join(this.dir, f));
      } catch {
        /* already gone */
      }
    }
  }

  /** Keeps the newest finished batches. Running and needs-attention ones are never removed, since they still matter. */
  private prune(): void {
    const finished = this.ids()
      .map((id) => this.read(id))
      .filter((j): j is Journal => !!j && j !== 'corrupt' && (j.state === 'done' || j.state === 'undone' || j.state === 'rolled-back'))
      .sort((a, b) => b.at - a.at);
    for (const j of finished.slice(MAX_FINISHED)) {
      for (const f of [this.file(j.id), this.logFile(j.id)]) {
        try {
          unlinkSync(f);
        } catch {
          /* already gone */
        }
      }
    }
  }

  private file(id: string): string { return join(this.dir, `${id}.json`); }
  private logFile(id: string): string { return join(this.dir, `${id}.log`); }
}

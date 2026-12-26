import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, statSync, unlinkSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { BIN_NAME, buildPlan, type BinItem, type OrgRow, type OrganiseEntry, type OrganiseJournalInfo, type OrganiseOptions, type OrganisePlan, type OrganiseResult } from '@shared/organise';
import type { Db } from '../db/database';
import type { Indexer } from '../library/indexer';
import type { LibraryRepo } from '../db/repo';
import type { AppPaths } from '../paths';
import { preserveCorrupt, writeJsonAtomic } from '../files/atomic';
import { nodeFs, pathKey, safeMove, sameFile, SimulatedCrash, type FsIo } from '../files/safe-move';

/** One rename of a pass. `size` is what the file was when planned: undo refuses to move back a file of another size. */
interface Move { from: string; to: string; size?: number }

interface Journal {
  id: string; at: number; rootId: number; rootName: string; rootPath: string;
  moves: Move[]; createdDirs: string[]; removedDirs: string[]; undone: boolean; binned?: number;
  /** Set while a pass runs. A pass that stopped with it still set stays in the history, and can be undone from there. */
  running?: boolean;
}

/** One entry of a library folder's `Gravity Bin/.gravity-bin.json`: where a binned file came from and where it sits now (relative to the library folder). */
interface BinRecord { id: string; from: string; bin: string; reason: string; at: number; extras: { from: string; bin: string }[] }

/** A planned entry with the names it will use: the main file first, then its sidecars, each with the size it had when planned. */
interface Work { entry: OrganiseEntry; bin: boolean; binId: string; pairs: (Move & { size: number })[] }

const MAX_JOURNALS = 20;
/** A partial download written to this recently is taken to be still running. */
const ACTIVE_MS = 24 * 60 * 60 * 1000;
const SUBTITLE = /\.(?:srt|ass|ssa|vtt|sub|idx)$/i;

/** True only when both files hold exactly the same bytes. Any doubt (unreadable, changed) is a no. */
export async function sameContents(a: string, b: string): Promise<boolean> {
  try {
    const [x, y] = await Promise.all([stat(a), stat(b)]);
    if (x.size !== y.size) return false;
    const fa = await open(a, 'r');
    try {
      const fb = await open(b, 'r');
      try {
        const ba = Buffer.alloc(1 << 20), bb = Buffer.alloc(1 << 20);
        for (let at = 0; at < x.size;) {
          const [ra, rb] = await Promise.all([fa.read(ba, 0, ba.length, at), fb.read(bb, 0, bb.length, at)]);
          if (ra.bytesRead === 0 || ra.bytesRead !== rb.bytesRead || !ba.subarray(0, ra.bytesRead).equals(bb.subarray(0, rb.bytesRead))) return false;
          at += ra.bytesRead;
        }
        return true;
      } finally { await fb.close(); }
    } finally { await fa.close(); }
  } catch { return false; }
}
const toNative = (rel: string) => rel.split('/').join(sep);
const isList = (v: unknown) => Array.isArray(v);

/**
 * Renames and moves files inside a library folder into a tidy layout. It never deletes a file: duplicates and leftovers
 * go to the folder's Gravity Bin, from where the user restores or deletes them. Every pass is journaled before its first
 * move, so a pass that stops partway can still be undone. Every move goes through safeMove, which refuses an occupied name.
 */
export class OrganiseService {
  private file: string;
  /** `trash` sends a file to the system's Recycle Bin. Without it nothing can be removed. */
  constructor(private db: Db, private repo: LibraryRepo, private indexer: Indexer, paths: AppPaths, private io: FsIo = nodeFs,
    private trash: (path: string) => Promise<void> = () => Promise.reject(new Error('No Recycle Bin is available'))) {
    this.file = join(paths.userData, 'organise-journal.json');
  }

  plan(o: OrganiseOptions): OrganisePlan {
    const root = this.repo.getRoot(o.rootId);
    if (!root) throw new Error('That folder is not in your library.');
    if (!root.online) throw new Error(`${root.name} is offline.`);
    const rows = this.db.all<Record<string, unknown>>(
      `SELECT m.*, mm.title AS ot, mm.year AS oy, sm.title AS os, me.title AS oe FROM media m
         LEFT JOIN meta_match mm ON mm.kind = 'movie' AND mm.key = CAST(m.id AS TEXT)
         LEFT JOIN meta_match sm ON sm.kind = 'series' AND sm.key = m.series_key
         LEFT JOIN meta_episode me ON me.series_key = m.series_key AND me.season = m.season AND me.episode = m.episode
        WHERE m.root_id = ? AND m.missing = 0 AND m.kind IN ('video','audio')`, [root.id]);
    const s = (v: unknown) => (typeof v === 'string' && v ? v : null);
    const n = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : null);
    const orgRows: OrgRow[] = [];
    for (const r of rows) {
      const p = s(r.path);
      if (!p) continue;
      const rel = relative(root.path, p).split(sep).join('/');
      if (rel.startsWith('..')) continue;
      orgRows.push({
        id: n(r.id)!, rel, kind: String(r.kind), vclass: s(r.vclass), ext: String(r.ext ?? ''),
        title: s(r.title), series: s(r.series), season: n(r.season), episode: n(r.episode), year: n(r.year),
        artist: s(r.artist), albumArtist: s(r.album_artist), album: s(r.album), trackNo: n(r.track_no), discNo: n(r.disc_no),
        onlineTitle: s(r.ot), onlineYear: n(r.oy), onlineSeries: s(r.os), onlineEpisodeTitle: s(r.oe),
        size: n(r.size), durationSec: n(r.duration), height: n(r.height), audioTracks: n(r.audio_tracks)
      });
    }
    const dirs = new Set(orgRows.map((r) => r.rel.includes('/') ? r.rel.slice(0, r.rel.lastIndexOf('/')) : ''));
    const siblings: string[] = [];
    for (const d of dirs) {
      try {
        for (const e of readdirSync(join(root.path, toNative(d)), { withFileTypes: true })) if (e.isFile()) siblings.push(d ? `${d}/${e.name}` : e.name);
      } catch { /* folder vanished; its files are skipped */ }
    }
    // Case-insensitive volumes treat "A.mkv" and "a.mkv" as one file, so compare names that way everywhere.
    const active = (rel: string) => { try { return Date.now() - statSync(join(root.path, toNative(rel))).mtimeMs < ACTIVE_MS; } catch { return true; } };
    return buildPlan(orgRows, o, root.path, siblings, (rel) => existsSync(join(root.path, toNative(rel))), active);
  }

  /** The plan the user sees: possible duplicates are compared byte for byte, and only real copies are marked `exact`. */
  async review(o: OrganiseOptions): Promise<OrganisePlan> {
    const plan = this.plan(o);
    const keepers = new Map(plan.entries.filter((e) => e.status !== 'bin').map((e) => [e.from, e]));
    for (const e of plan.entries) {
      if (!e.duplicate) continue;
      const at = (rel: string) => this.abs(plan.rootPath, rel);
      let exact = await sameContents(at(e.duplicate.keep.path), at(e.from));
      // Its subtitles go to the bin with it, so the kept copy must already have each of them.
      const theirs = keepers.get(e.duplicate.keep.path)?.sidecars.filter((s) => SUBTITLE.test(s.from)) ?? [];
      for (const s of e.sidecars.filter((x) => SUBTITLE.test(x.from))) {
        let found = false;
        for (const k of theirs) found ||= await sameContents(at(k.from), at(s.from));
        exact &&= found;
      }
      e.exact = exact;
      if (exact) e.reason = `Identical copy of ${e.duplicate.keep.path}`;
    }
    return plan;
  }

  /** Apply the chosen entries (by media id). Anything that went stale since planning is skipped, never forced. */
  async apply(o: OrganiseOptions, ids: number[]): Promise<OrganiseResult> {
    const result = await this.indexer.runExclusive(async () => this.pass(o, ids));
    // Scanned after the lock is released: a scan takes the lock itself.
    if (result.moved + result.binned > 0) await this.indexer.scanRoot(o.rootId);
    return result;
  }

  history(): OrganiseJournalInfo[] {
    return this.load().map((j) => ({ id: j.id, at: j.at, rootId: j.rootId, rootName: j.rootName, moved: j.moves.length, binned: j.binned ?? 0, undone: j.undone })).reverse();
  }

  /**
   * Puts a pass back. Works on a pass that stopped partway too: a file whose planned move never ran is left alone,
   * a leftover second name is removed, and a file that changed or whose old name was taken is reported, not forced.
   */
  async undo(id: string): Promise<OrganiseResult> {
    const { result, rootId } = await this.indexer.runExclusive(async () => this.unwind(id));
    if (result.moved > 0) await this.indexer.scanRoot(rootId);
    return result;
  }

  // ---- Gravity Bin -------------------------------------------------------

  /** Everything the tidy-up has put in this folder's Gravity Bin, newest first. */
  bin(rootId: number): BinItem[] {
    const root = this.repo.getRoot(rootId);
    if (!root || !root.online) return [];
    const size = (rel: string) => { try { return statSync(this.abs(root.path, rel)).size; } catch { return -1; } };
    const items: BinItem[] = [];
    for (const r of this.loadBin(root.path)) {
      const own = size(r.bin);
      if (own < 0) continue; // not there (taken out by hand, or never moved because the pass stopped)
      items.push({ id: r.id, name: basename(r.from), from: r.from, reason: r.reason, at: r.at, size: own + r.extras.reduce((t, x) => t + Math.max(0, size(x.bin)), 0), extras: r.extras.length });
    }
    return items.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
  }

  /** Put binned items back where they came from (next to the original name if that spot is taken now). */
  async binRestore(rootId: number, ids: string[]): Promise<OrganiseResult> {
    const root = this.binRoot(rootId);
    const result = await this.indexer.runExclusive(async () => this.restoreFromBin(root, ids));
    if (result.moved > 0) await this.indexer.scanRoot(root.id);
    return result;
  }

  /** Send binned items to the system's Recycle Bin. This is the only way the tidy-up removes a file, and only when asked to. */
  async binDelete(rootId: number, ids: string[]): Promise<OrganiseResult> {
    const root = this.binRoot(rootId);
    const want = new Set(ids);
    const keep: BinRecord[] = [];
    const touched = new Set<string>();
    const errors: string[] = [];
    let moved = 0;
    let failed = 0;
    for (const r of this.loadBin(root.path)) {
      if (!want.has(r.id)) { keep.push(r); continue; }
      try {
        for (const p of [r, ...r.extras]) {
          const abs = this.inBin(root.path, p.bin);
          // If the Recycle Bin refuses (some network drives), the file stays in the Gravity Bin.
          if (existsSync(abs)) await this.trash(abs);
          touched.add(dirname(abs));
        }
        moved++;
      } catch (err) { failed++; errors.push(`${r.from}: ${(err as Error).message}`); keep.push(r); }
    }
    this.trySaveBin(root.path, keep);
    this.pruneEmpty(root.path, touched);
    return { moved, binned: 0, failed, errors, journalId: null };
  }

  // ---- passes ------------------------------------------------------------

  /** One Clean-Up pass. Runs under the scan lock; the caller rescans afterwards. */
  private pass(o: OrganiseOptions, ids: number[]): OrganiseResult {
    const plan = this.plan(o);
    const root = this.repo.getRoot(o.rootId)!;
    const want = new Set(ids);
    const errors: string[] = [];
    let failed = 0;
    // Bin first: a duplicate may be sitting on the name its better twin is about to take.
    const todo = plan.entries
      .filter((e) => (e.status === 'move' || e.status === 'bin') && want.has(e.id))
      .sort((a, b) => Number(b.status === 'bin') - Number(a.status === 'bin'));

    // Every name is chosen before anything moves, so the journal and the bin list can say where each file will go.
    const claimed = new Set<string>();
    const work: Work[] = [];
    for (const e of todo) {
      try {
        const bin = e.status === 'bin';
        const pairs: Work['pairs'] = [];
        for (const p of [{ from: e.from, to: e.to }, ...e.sidecars]) {
          const src = this.abs(root.path, p.from);
          if (!existsSync(src)) throw new Error(`${p.from} is gone`);
          let to = p.to;
          if (bin) {
            to = this.freeName(root.path, p.to, claimed);
          } else {
            if (existsSync(this.abs(root.path, p.to)) && pathKey(this.abs(root.path, p.to)) !== pathKey(src)) throw new Error(`${p.to} already exists`);
            if (claimed.has(pathKey(p.to))) throw new Error(`${p.to} is already taken by another file in this tidy-up`);
            claimed.add(pathKey(p.to));
          }
          pairs.push({ from: p.from, to, size: statSync(src).size });
        }
        work.push({ entry: e, bin, binId: randomUUID(), pairs });
      } catch (err) {
        failed++;
        errors.push(`${e.from}: ${(err as Error).message}`);
      }
    }
    if (work.length === 0) return { moved: 0, binned: 0, failed, errors, journalId: null };

    const journal: Journal = {
      id: `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`, at: Date.now(), rootId: root.id, rootName: root.name, rootPath: root.path,
      moves: work.flatMap((w) => w.pairs), createdDirs: this.foldersToCreate(root.path, work), removedDirs: [], undone: false, binned: 0, running: true
    };
    const intents = work.filter((w) => w.bin).map((w) => this.binRecordFor(w, new Set(w.pairs), journal.at)).flat();
    const plannedBins = work.filter((w) => w.bin).flatMap((w) => w.pairs.slice(0, 1).map((p) => p.to));

    // Write-ahead: the whole pass is on disk before the first move, so an interruption can always be undone.
    try {
      this.replaceJournal(journal);
    } catch {
      return { moved: 0, binned: 0, failed: failed + work.length, errors: [...errors, 'Could not save the tidy-up journal, so nothing was changed.'], journalId: null };
    }
    if (intents.length > 0) {
      try {
        this.saveBin(root.path, this.binListWith(root.path, plannedBins, intents));
      } catch {
        this.dropJournal(journal.id);
        return { moved: 0, binned: 0, failed: failed + work.length, errors: [...errors, 'Could not save the Gravity Bin list, so nothing was changed.'], journalId: null };
      }
    }

    const touched = new Set<string>();
    const landed = new Set<object>(); // pairs whose file is at its new name now
    let moved = 0;
    let binned = 0;
    for (const w of work) {
      const done: Work['pairs'] = [];
      try {
        for (const p of w.pairs) {
          const src = this.abs(root.path, p.from);
          if (!existsSync(src)) throw new Error(`${p.from} is gone`);
          mkdirSync(dirname(this.abs(root.path, p.to)), { recursive: true });
          safeMove(src, this.abs(root.path, p.to), this.io);
          done.push(p);
          landed.add(p);
          touched.add(dirname(src));
        }
        if (w.bin) binned++;
        else moved++;
      } catch (err) {
        if (err instanceof SimulatedCrash) throw err;
        // An entry lands whole or not at all: put back what moved, last first. What cannot go back stays in the journal.
        for (const p of done.reverse()) {
          try {
            safeMove(this.abs(root.path, p.to), this.abs(root.path, p.from), this.io);
            landed.delete(p);
          } catch (e) {
            if (e instanceof SimulatedCrash) throw e;
          }
        }
        failed++;
        errors.push(`${w.entry.from}: ${(err as Error).message}`);
      }
    }

    // Settle to what really happened. Planned moves that never ran drop out of the journal and the bin list.
    journal.moves = journal.moves.filter((m) => landed.has(m));
    journal.binned = binned;
    journal.removedDirs = this.pruneEmpty(root.path, touched);
    journal.running = false;
    if (intents.length > 0) {
      const finals = work.filter((w) => w.bin).flatMap((w) => this.binRecordFor(w, landed, journal.at));
      try {
        this.saveBin(root.path, this.binListWith(root.path, plannedBins, finals));
      } catch (err) {
        errors.push(`The Gravity Bin list could not be saved (${(err as Error).message}). The files are still in the bin.`);
      }
    }
    if (journal.moves.length === 0) {
      this.dropJournal(journal.id);
      return { moved, binned, failed, errors, journalId: null };
    }
    try {
      this.replaceJournal(journal);
    } catch {
      errors.push('The tidy-up journal could not be updated; undo will check each file.');
    }
    return { moved, binned, failed, errors, journalId: journal.id };
  }

  /** Reverses a pass: each file goes back only if it is the file that was moved and its old name is free. */
  private unwind(id: string): { result: OrganiseResult; rootId: number } {
    const all = this.load();
    const j = all.find((x) => x.id === id);
    if (!j) throw new Error('That tidy-up is no longer in the history.');
    if (j.undone) throw new Error('That tidy-up was already undone.');
    const errors: string[] = [];
    let moved = 0;
    let failed = 0;
    const settled = new Set<string>(); // `to` names whose file is back, never moved, or deliberately removed from the bin
    for (const d of j.removedDirs) { try { mkdirSync(d, { recursive: true }); } catch { /* recreated below if needed */ } }
    for (const m of [...j.moves].reverse()) {
      const cur = this.abs(j.rootPath, m.to);
      const orig = this.abs(j.rootPath, m.from);
      const inBin = m.to.startsWith(`${BIN_NAME}/`);
      try {
        if (!existsSync(cur)) {
          // Never moved (the pass stopped first), put back by hand, or removed from the bin on purpose: nothing to undo.
          if (inBin || existsSync(orig)) { settled.add(m.to); continue; }
          throw new Error(`${m.to} is no longer there`);
        }
        if (existsSync(orig) && pathKey(orig) !== pathKey(cur)) {
          // Two names for one file: a move that stopped between linking and unlinking. The old name keeps the file.
          if (!this.sameEntry(orig, cur)) throw new Error(`${m.from} is occupied by another file`);
          this.io.unlinkSync(cur);
          settled.add(m.to);
          moved++;
          continue;
        }
        if (m.size !== undefined && statSync(cur).size !== m.size) throw new Error(`${m.to} changed since the tidy-up, so it was left in place`);
        mkdirSync(dirname(orig), { recursive: true });
        safeMove(cur, orig, this.io);
        settled.add(m.to);
        moved++;
      } catch (err) {
        if (err instanceof SimulatedCrash) throw err;
        failed++;
        errors.push((err as Error).message);
      }
    }
    if (settled.size > 0) {
      try {
        this.saveBin(j.rootPath, this.loadBin(j.rootPath).filter((r) => !(settled.has(r.bin) && r.extras.every((x) => settled.has(x.bin)))));
      } catch (err) {
        errors.push(`The Gravity Bin list could not be updated (${(err as Error).message}).`);
      }
    }
    this.pruneEmpty(j.rootPath, new Set(j.createdDirs));
    j.undone = failed === 0;
    j.running = false;
    try {
      this.replaceJournal(j);
    } catch {
      errors.push('The tidy-up journal could not be updated.');
    }
    return { result: { moved, binned: 0, failed, errors, journalId: j.id }, rootId: j.rootId };
  }

  private restoreFromBin(root: { id: number; path: string }, ids: string[]): OrganiseResult {
    const want = new Set(ids);
    const keep: BinRecord[] = [];
    const touched = new Set<string>();
    const errors: string[] = [];
    let moved = 0;
    let failed = 0;
    for (const r of this.loadBin(root.path)) {
      if (!want.has(r.id)) { keep.push(r); continue; }
      try {
        for (const p of [{ from: r.from, bin: r.bin }, ...r.extras]) {
          const src = this.inBin(root.path, p.bin);
          if (!existsSync(src)) continue;
          const dst = this.abs(root.path, this.freeName(root.path, p.from));
          mkdirSync(dirname(dst), { recursive: true });
          safeMove(src, dst, this.io);
          touched.add(dirname(src));
        }
        moved++;
      } catch (err) {
        if (err instanceof SimulatedCrash) throw err;
        failed++;
        errors.push(`${r.from}: ${(err as Error).message}`);
        keep.push(r);
      }
    }
    this.trySaveBin(root.path, keep);
    this.pruneEmpty(root.path, touched);
    return { moved, binned: 0, failed, errors, journalId: null };
  }

  /** The bin record a planned or settled bin entry should carry: the main file if it landed, otherwise each part that did. */
  private binRecordFor(w: Work, landed: Set<object>, at: number): BinRecord[] {
    const [main, ...rest] = w.pairs;
    if (landed.has(main!)) {
      return [{ id: w.binId, from: w.entry.from, bin: main!.to, reason: w.entry.reason ?? '', at, extras: rest.filter((p) => landed.has(p)).map((p) => ({ from: p.from, bin: p.to })) }];
    }
    return w.pairs.filter((p) => landed.has(p)).map((p) => ({ id: randomUUID(), from: p.from, bin: p.to, reason: w.entry.reason ?? '', at, extras: [] }));
  }

  /** The bin list without the records for `drop`, plus `add`. */
  private binListWith(rootPath: string, drop: string[], add: BinRecord[]): BinRecord[] {
    const dropKeys = new Set(drop.map(pathKey));
    return [...this.loadBin(rootPath).filter((r) => !dropKeys.has(pathKey(r.bin))), ...add];
  }

  /**
   * The folders a pass will need that do not exist yet, written into the journal up front. A pass that stops partway
   * never gets to record the folders it made, so undo removes any of these that are still empty.
   */
  private foldersToCreate(rootPath: string, work: Work[]): string[] {
    const folders = new Set<string>();
    for (const w of work) {
      for (const p of w.pairs) {
        for (let d = dirname(this.abs(rootPath, p.to)); d.length > rootPath.length && !existsSync(d); d = dirname(d)) folders.add(d);
      }
    }
    return [...folders].sort((a, b) => a.length - b.length);
  }

  private sameEntry(a: string, b: string): boolean {
    try {
      return sameFile(this.io.lstatSync(a), this.io.lstatSync(b));
    } catch {
      return false;
    }
  }

  private abs(rootPath: string, rel: string): string {
    return join(rootPath, toNative(rel));
  }

  private binRoot(rootId: number) {
    const root = this.repo.getRoot(rootId);
    if (!root) throw new Error('That folder is not in your library.');
    if (!root.online) throw new Error(`${root.name} is offline.`);
    return root;
  }

  /** Absolute path of something inside the bin. Refuses anything that points elsewhere, since this is what deletes. */
  private inBin(rootPath: string, rel: string): string {
    if (!rel.startsWith(`${BIN_NAME}/`) || rel.split('/').includes('..')) throw new Error(`${rel} is not inside the Gravity Bin`);
    return this.abs(rootPath, rel);
  }

  /** `rel`, or `name (2).ext`, `name (3).ext`… when that path is taken on disk or was claimed earlier in the same pass. */
  private freeName(rootPath: string, rel: string, claimed = new Set<string>()): string {
    const taken = (r: string) => claimed.has(pathKey(r)) || existsSync(this.abs(rootPath, r));
    const pick = (r: string) => { claimed.add(pathKey(r)); return r; };
    if (!taken(rel)) return pick(rel);
    const dot = rel.lastIndexOf('.');
    const [base, ext] = dot > rel.lastIndexOf('/') + 1 ? [rel.slice(0, dot), rel.slice(dot)] : [rel, ''];
    for (let i = 2; ; i++) {
      const cand = `${base} (${i})${ext}`;
      if (!taken(cand)) return pick(cand);
    }
  }

  private binFile(rootPath: string) { return join(rootPath, BIN_NAME, '.gravity-bin.json'); }

  private loadBin(rootPath: string): BinRecord[] {
    try { const v = JSON.parse(readFileSync(this.binFile(rootPath), 'utf8')) as unknown; return Array.isArray(v) ? (v as BinRecord[]) : []; } catch { return []; }
  }

  /**
   * Writes the bin list atomically. An empty list removes the file so an empty Gravity Bin folder can go too.
   * A list that cannot be parsed is kept aside first, never overwritten. Throws when it cannot be saved.
   */
  private saveBin(rootPath: string, list: BinRecord[]): void {
    const file = this.binFile(rootPath);
    preserveCorrupt(file, isList);
    if (list.length === 0) {
      try { unlinkSync(file); } catch { /* no list to remove */ }
      return;
    }
    mkdirSync(join(rootPath, BIN_NAME), { recursive: true });
    writeJsonAtomic(file, list);
  }

  private trySaveBin(rootPath: string, list: BinRecord[]): void {
    try { this.saveBin(rootPath, list); } catch { /* the files themselves are safe in the bin either way */ }
  }

  /** Remove directories that are now empty, deepest first, never above the library folder. rmdir fails on non-empty ones, which is the point. */
  private pruneEmpty(rootPath: string, dirs: Set<string>): string[] {
    const removed: string[] = [];
    const queue = [...dirs].filter((d) => d.startsWith(rootPath + sep)).sort((a, b) => b.length - a.length);
    for (const start of queue) {
      for (let d = start; d.startsWith(rootPath + sep); d = dirname(d)) {
        try { if (readdirSync(d).length > 0) break; rmdirSync(d); removed.push(d); } catch { break; }
      }
    }
    return removed;
  }

  private load(): Journal[] {
    try { const v = JSON.parse(readFileSync(this.file, 'utf8')) as unknown; return Array.isArray(v) ? (v as Journal[]) : []; } catch { return []; }
  }

  /** Atomic. A journal that cannot be parsed is kept aside as `.corrupt-<time>` first, never overwritten. Throws when it cannot be saved. */
  private write(list: Journal[]): void {
    preserveCorrupt(this.file, isList);
    writeJsonAtomic(this.file, list.slice(-MAX_JOURNALS));
  }

  private replaceJournal(j: Journal): void {
    const list = this.load();
    const i = list.findIndex((x) => x.id === j.id);
    if (i >= 0) list[i] = j;
    else list.push(j);
    this.write(list);
  }

  private dropJournal(id: string): void {
    try { this.write(this.load().filter((x) => x.id !== id)); } catch { /* an entry for moves that never happened is harmless */ }
  }
}

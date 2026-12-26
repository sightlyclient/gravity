import { readdirSync, statSync, type Dirent } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { extOf } from '@shared/formats';
import { naturalCompare } from '@shared/natural-sort';
import { buildRenamePlan, type RenameBatchInfo, type RenameFile, type RenamePlan, type RenameRequest, type RenameResult } from '@shared/rename';
import type { LibraryRoot } from '@shared/types';
import type { Db } from '../db/database';
import type { LibraryRepo } from '../db/repo';
import type { Indexer } from '../library/indexer';
import type { AppPaths } from '../paths';
import { BatchStore, type FileMove, type MoveResult, type RecoverReport, type UndoOutcome } from './batch';

const STALE = 'The files changed since the preview. Check the new preview and try again.';

interface MediaRow {
  id: number; path: string; kind: RenameFile['kind']; title: string | null; series: string | null; season: number | null;
  episode: number | null; year: number | null; artist: string | null; album_artist: string | null; album: string | null;
  track_no: number | null; disc_no: number | null; duration: number | null; height: number | null;
}

const SELECT_MEDIA = `SELECT m.id, m.path, m.kind, m.title, m.series, m.season, m.episode, m.year, m.artist, m.album_artist, m.album,
  m.track_no, m.disc_no, m.duration, m.height FROM media m`;

const failed = (message: string): RenameResult => ({ ok: false, renamed: 0, batchId: null, errors: [message], rolledBack: false });
const toNative = (rel: string) => rel.split('/').join(sep);
const prefixEnd = (p: string) => p.slice(0, -1) + String.fromCharCode(p.charCodeAt(p.length - 1) + 1);
/** Moves that really landed at their new name (or, for undo, their old one). Sidecars have no library row and are not counted. */
const landed = (moves: MoveResult[]) => moves.filter((m) => m.status === 'moved' && m.mediaId != null).map((m) => ({ mediaId: m.mediaId!, to: m.to }));

function recoverMessage(r: RecoverReport): string {
  switch (r.state) {
    case 'rolled-back': return `An interrupted rename in ${r.rootName} was undone. Its files are back under their old names.`;
    case 'needs-attention': return `An interrupted rename in ${r.rootName} could not be fully undone: ${r.stuck.slice(0, 3).join('; ')}. Nothing was deleted.`;
    case 'waiting': return `An interrupted rename in ${r.rootName} will be undone when its folder is connected again.`;
    default: return 'A rename journal could not be read, so it was left in place. Nothing was changed.';
  }
}

/**
 * Bulk rename for a library folder. Renames never leave their folder. Every batch is journaled through BatchStore,
 * so an interruption puts every file back under its old name, and nothing is deleted or overwritten.
 */
export class BulkRenameService {
  private readonly batches: BatchStore;

  constructor(private readonly db: Db, private readonly repo: LibraryRepo, private readonly indexer: Indexer, paths: AppPaths) {
    this.batches = new BatchStore(join(paths.userData, 'rename-journal'));
  }

  /** The folders of a library folder as `/`-separated paths relative to it; '' is the library folder itself. */
  folders(rootId: number): string[] {
    const root = this.reachableRoot(rootId);
    const rels = this.db.all<{ path: string }>('SELECT path FROM dirs WHERE root_id = ?', [rootId])
      .map((r) => relative(root.path, r.path).split(sep).join('/'))
      .filter((r) => r !== '' && r !== '..' && !r.startsWith('../'));
    return ['', ...rels.sort(naturalCompare)];
  }

  plan(req: RenameRequest): RenamePlan {
    return this.planFor(req, this.reachableRoot(req.rootId)).plan;
  }

  /**
   * Applies a previewed plan. The plan is worked out again under the scan lock, and nothing is renamed unless it still
   * has the fingerprint the user previewed. The library rows follow the files, then the folders are rescanned.
   */
  async apply(req: RenameRequest, signature: string): Promise<RenameResult> {
    const root = this.reachableRoot(req.rootId);
    const { result, dirs } = await this.indexer.runExclusive(async (): Promise<{ result: RenameResult; dirs: Set<string> }> => {
      const dirs = new Set<string>();
      const { plan, byRel } = this.planFor(req, root);
      if (plan.signature !== signature) return { result: failed(STALE), dirs };
      const planned = plan.entries.filter((e) => e.status === 'rename');
      if (planned.length === 0) return { result: { ok: true, renamed: 0, batchId: null, errors: [], rolledBack: false }, dirs };
      let moves: FileMove[];
      try {
        moves = planned.flatMap((e) => {
          const f = byRel.get(e.from)!;
          const main: FileMove = { from: this.abs(root, e.from), to: this.abs(root, e.to), size: f.size, mtimeMs: f.mtimeMs, mediaId: e.mediaId };
          const side = e.sidecars.map((s): FileMove => {
            const st = statSync(this.abs(root, s.from));
            return { from: this.abs(root, s.from), to: this.abs(root, s.to), size: st.size, mtimeMs: st.mtimeMs };
          });
          return [main, ...side];
        });
      } catch {
        return { result: failed(STALE), dirs }; // a sidecar disappeared since the preview
      }
      for (const m of moves) dirs.add(dirname(m.from)).add(dirname(m.to));
      const out = this.batches.run({ rootId: root.id, rootName: root.name, rootPath: root.path }, moves);
      const moved = landed(out.moves);
      this.syncRows(moved);
      return {
        result: { ok: out.state === 'done', renamed: moved.length, batchId: out.id, errors: out.errors, rolledBack: out.state === 'rolled-back' },
        dirs
      };
    });
    await this.rescan(root.id, dirs);
    return result;
  }

  history(): RenameBatchInfo[] {
    return this.batches.list();
  }

  /** Puts a finished batch back under its old names. `batchId` in the result is the batch the user picked. */
  async undo(batchId: string): Promise<RenameResult> {
    const { result, rootId, dirs } = await this.indexer.runExclusive(async (): Promise<{ result: RenameResult; rootId: number | null; dirs: Set<string> }> => {
      const dirs = new Set<string>();
      let out: UndoOutcome;
      try {
        out = this.batches.undo(batchId);
      } catch (err) {
        return { result: failed((err as Error).message), rootId: null, dirs };
      }
      for (const m of out.moves) dirs.add(dirname(m.from)).add(dirname(m.to));
      const moved = landed(out.moves);
      this.syncRows(moved);
      return {
        result: { ok: out.undone, renamed: moved.length, batchId: out.original, errors: out.errors, rolledBack: out.state === 'rolled-back' },
        rootId: out.rootId,
        dirs
      };
    });
    if (rootId != null) await this.rescan(rootId, dirs);
    return result;
  }

  /**
   * Finishes renames an interruption left half done. Called at start-up, before anything scans the library, and
   * returns one message per affected batch for the user.
   */
  recover(): Promise<string[]> {
    return this.indexer.runExclusive(async () => {
      const messages: string[] = [];
      for (const r of this.batches.recover()) {
        this.syncRows(landed(r.moves));
        messages.push(recoverMessage(r));
      }
      return messages;
    });
  }

  // ---------------------------------------------------------------------------

  /** Plans the request against the disk as it is now. Read-only apart from the library rows it reads. */
  private planFor(req: RenameRequest, root: LibraryRoot): { plan: RenamePlan; byRel: Map<string, RenameFile> } {
    const scope = this.scopeDir(root, req.dir);
    const files = this.renameFiles(root, scope, req.recursive);
    // A rename never leaves its folder, so the folders of the files are all the names that can clash.
    const folders = new Set([scope, ...files.map((f) => dirname(this.abs(root, f.rel)))]);
    const existing: { rel: string; isFile: boolean }[] = [];
    for (const d of folders) {
      let entries: Dirent[];
      try {
        entries = readdirSync(d, { withFileTypes: true });
      } catch {
        continue; // a folder that cannot be listed contributes no names; its files were checked when they were read
      }
      const base = relative(root.path, d).split(sep).join('/');
      for (const e of entries) existing.push({ rel: base ? `${base}/${e.name}` : e.name, isFile: !e.isDirectory() });
    }
    const plan = buildRenamePlan(files, req, { existing, rootPathLength: root.path.length });
    return { plan, byRel: new Map(files.map((f) => [f.rel, f])) };
  }

  /** Library media in the folder (and below it, when recursive) that still exists on disk as a file. */
  private renameFiles(root: LibraryRoot, scope: string, recursive: boolean): RenameFile[] {
    const lo = scope + sep;
    const rows = recursive
      ? this.db.all<MediaRow>(`${SELECT_MEDIA} WHERE m.root_id = ? AND m.missing = 0 AND m.ext <> '' AND m.path >= ? AND m.path < ? ORDER BY m.path`, [root.id, lo, prefixEnd(lo)])
      : this.db.all<MediaRow>(`${SELECT_MEDIA} WHERE m.root_id = ? AND m.missing = 0 AND m.ext <> '' AND m.dir = ? ORDER BY m.path`, [root.id, scope]);
    const files: RenameFile[] = [];
    for (const r of rows) {
      let st;
      try {
        st = statSync(r.path);
      } catch {
        continue; // gone since the last scan: not something to rename
      }
      if (!st.isFile()) continue;
      files.push({
        rel: relative(root.path, r.path).split(sep).join('/'), mediaId: r.id, kind: r.kind, size: st.size, mtimeMs: st.mtimeMs,
        title: r.title, show: r.series, season: r.season, episode: r.episode, year: r.year,
        artist: r.album_artist || r.artist, album: r.album, trackNo: r.track_no, discNo: r.disc_no, durationSec: r.duration, height: r.height
      });
    }
    return files;
  }

  /**
   * Points the library rows of moved files at their new paths. Rows are parked under placeholder paths first, so two
   * files swapping names cannot collide on the unique path. A stale row still holding a target path is kept as missing
   * rather than deleted, so its favourites survive if the file comes back.
   */
  private syncRows(moved: { mediaId: number; to: string }[]): void {
    if (moved.length === 0) return;
    const ids = new Set(moved.map((m) => m.mediaId));
    this.db.tx(() => {
      for (const m of moved) this.db.run('UPDATE media SET path = ? WHERE id = ?', [`\u0000moving:${m.mediaId}`, m.mediaId]);
      for (const m of moved) {
        for (const r of this.db.all<{ id: number }>('SELECT id FROM media WHERE path = ?', [m.to])) {
          if (!ids.has(r.id)) this.db.run('UPDATE media SET path = ?, missing = 1 WHERE id = ?', [`\u0000stale:${r.id}`, r.id]);
        }
      }
      // mtime_ms = 0 makes the next scan read the file again, so its title and tags follow the new name.
      for (const m of moved) {
        this.db.run('UPDATE media SET path = ?, dir = ?, file_name = ?, ext = ?, mtime_ms = 0 WHERE id = ?', [m.to, dirname(m.to), basename(m.to), extOf(m.to), m.mediaId]);
      }
    });
  }

  /** Scans the folders that changed. Called after the lock is released, since a scan takes it. */
  private async rescan(rootId: number, dirs: Set<string>): Promise<void> {
    if (dirs.size > 0 && this.repo.getRoot(rootId)) await this.indexer.scanDirs(rootId, [...dirs]);
    this.indexer.flushChanges();
  }

  /** The library folder, provided it is there. An empty folder that held media is an unmounted drive, not an empty library. */
  private reachableRoot(rootId: number): LibraryRoot {
    const root = this.repo.getRoot(rootId);
    if (!root) throw new Error('That folder is not in your library.');
    let reachable = false;
    try {
      reachable = statSync(root.path).isDirectory() && !(root.itemCount > 0 && readdirSync(root.path).length === 0);
    } catch {
      reachable = false;
    }
    if (!reachable) throw new Error(`${root.name} is offline. Connect it and try again.`);
    return root;
  }

  /** The absolute folder a request works on. Anything that could point outside the library folder is refused. */
  private scopeDir(root: LibraryRoot, dir: string): string {
    if (isAbsolute(dir) || dir.split(/[\\/]/).some((seg) => seg === '..')) throw new Error('That folder is not in this library.');
    const at = join(root.path, dir.split(/[\\/]/).filter(Boolean).join(sep));
    let isDir = false;
    try {
      isDir = statSync(at).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) throw new Error('That folder no longer exists.');
    return at;
  }

  private abs(root: LibraryRoot, rel: string): string {
    return join(root.path, toNative(rel));
  }
}

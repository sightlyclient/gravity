import { dirname } from 'node:path';
import watcher, { type AsyncSubscription } from '@parcel/watcher';
import type { LibraryRoot } from '@shared/types';
import type { Indexer } from './indexer';
import { logger } from '../log';

const log = logger('watcher');

interface Watch {
  sub: AsyncSubscription;
  dirs: Set<string>;
  timer: NodeJS.Timeout | null;
}

/** A subscription that is still being created. `cancelled` is set if its root is removed or stopped meanwhile. */
interface Pending {
  cancelled: boolean;
  done: Promise<void>;
}

/**
 * Event-driven change detection: the OS tells us when something changes (inotify, FSEvents,
 * ReadDirectoryChangesW), so an idle library causes zero disk activity. Events are debounced
 * so copying a season of episodes triggers one rescan after the copy settles, not hundreds.
 */
export class LibraryWatcher {
  private readonly watches = new Map<number, Watch>();
  /** Roots we couldn't watch (network drive, inotify limit) fall back to a periodic quick scan. */
  private readonly polling = new Map<number, NodeJS.Timeout>();
  /** Subscriptions still being created: overlapping sync() calls must not subscribe the same root twice. */
  private readonly starting = new Map<number, Pending>();

  constructor(private readonly indexer: Indexer, private readonly quietMs = 1500, private readonly pollMs = 15 * 60_000) {}

  async sync(roots: LibraryRoot[], enabled: boolean): Promise<void> {
    const want = new Map(roots.filter((r) => enabled && r.enabled && r.watch).map((r) => [r.id, r]));
    for (const id of [...this.watches.keys(), ...this.starting.keys()]) if (!want.has(id)) await this.stop(id);
    for (const id of [...this.polling.keys()]) if (!want.has(id)) this.stopPolling(id);
    for (const r of want.values()) {
      if (this.watches.has(r.id) || this.polling.has(r.id)) continue;
      const pending = this.starting.get(r.id);
      if (pending && !pending.cancelled) continue;
      // A cancelled start is still winding down; let it finish before this root is started again.
      if (pending) await pending.done;
      await this.start(r);
    }
  }

  private start(root: LibraryRoot): Promise<void> {
    const pending: Pending = { cancelled: false, done: Promise.resolve() };
    this.starting.set(root.id, pending);
    pending.done = this.subscribe(root, pending);
    return pending.done;
  }

  private async subscribe(root: LibraryRoot, pending: Pending): Promise<void> {
    try {
      const w: Watch = { dirs: new Set(), timer: null, sub: undefined as unknown as AsyncSubscription };
      w.sub = await watcher.subscribe(
        root.path,
        (err, events) => {
          if (err) { log.warn(`Watch error on ${root.path}:`, err.message); return; }
          for (const e of events) {
            // A file change dirties its folder; a folder change dirties itself and its parent.
            w.dirs.add(dirname(e.path));
            if (e.type !== 'update') w.dirs.add(e.path);
          }
          if (w.timer) clearTimeout(w.timer);
          w.timer = setTimeout(() => {
            const dirs = [...w.dirs];
            w.dirs.clear();
            w.timer = null;
            void this.indexer.scanDirs(root.id, dirs);
          }, this.quietMs);
        },
        { ignore: ['**/.*', '**/@eaDir/**', '**/$RECYCLE.BIN/**', '**/System Volume Information/**', '**/*.part', '**/*.partial', '**/*.crdownload', '**/*.tmp'] }
      );
      if (pending.cancelled) { await w.sub.unsubscribe().catch(() => {}); return; }
      this.watches.set(root.id, w);
      log.info(`Watching ${root.path}`);
    } catch (err) {
      if (pending.cancelled) return;
      log.warn(`Cannot watch ${root.path} (${(err as Error).message}); falling back to periodic scans`);
      const t = setInterval(() => void this.indexer.scanRoot(root.id), this.pollMs);
      t.unref();
      this.polling.set(root.id, t);
    } finally {
      this.starting.delete(root.id);
    }
  }

  private async stop(id: number): Promise<void> {
    // A subscription still being created is cancelled; its start unsubscribes it as soon as it lands.
    const pending = this.starting.get(id);
    if (pending) { pending.cancelled = true; await pending.done; }
    const w = this.watches.get(id);
    if (!w) return;
    if (w.timer) clearTimeout(w.timer);
    this.watches.delete(id);
    try { await w.sub.unsubscribe(); } catch { /* already gone */ }
  }

  private stopPolling(id: number): void {
    const t = this.polling.get(id);
    if (t) clearInterval(t);
    this.polling.delete(id);
  }

  async stopAll(): Promise<void> {
    for (const id of [...this.watches.keys(), ...this.starting.keys()]) await this.stop(id);
    for (const id of [...this.polling.keys()]) this.stopPolling(id);
  }
}

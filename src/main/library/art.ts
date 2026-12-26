import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { IMAGE_EXTS } from '@shared/formats';
import { naturalCompare } from '@shared/natural-sort';
import type { SettingsStore } from '../settings-store';
import type { AppPaths } from '../paths';
import type { LibraryRepo } from '../db/repo';
import type { Ffmpeg } from '../media/ffmpeg';
import { PdfReader } from '../readers/pdf';
import { ZipArchive } from '../readers/zip';
import { loadSharp } from '../native-modules';
import { drives } from './drive';
import { isComicPageName } from './extract';
import { logger } from '../log';

const log = logger('art');

export type ArtSize = 'thumb' | 'large';
const DIMENSIONS: Record<ArtSize, number> = { thumb: 480, large: 1600 };

type Row = Record<string, unknown>;

const MAX_ATTEMPTS = 3;
const RETRY_AFTER_MS = 60_000;

interface Job {
  run: () => Promise<void>;
  aborted: () => boolean;
}

/** One artwork file being made. Every request for the same thumbnail waits on the same flight. */
interface Flight {
  promise: Promise<string | null>;
  resolve: (path: string | null) => void;
  /** Requests still waiting for the file. A request without a signal never leaves. */
  waiting: number;
  /** The job has left the queue: it runs to the end, so the file still lands in the cache. */
  started: boolean;
  /** Every request left while the job was still queued: the pump skips it. */
  dropped: boolean;
}

/**
 * Generates and caches artwork lazily, the first time a view asks for it. Requests are served
 * newest-first (LIFO): when someone scrolls fast through a grid, the tiles currently on screen
 * win over the ones they've already scrolled past — which also keeps a spinning disk from
 * seeking for thumbnails nobody will see.
 */
export class ArtService {
  private stack: Job[] = [];
  private active = 0;
  private inflight = new Map<string, Flight>();
  private zipPages = new Map<string, string>();
  private failures = new Map<string, { count: number; at: number }>();

  constructor(
    private readonly repo: LibraryRepo,
    private readonly ffmpeg: Ffmpeg,
    private readonly paths: AppPaths,
    private readonly settings: SettingsStore
  ) {}

  private concurrency(): number {
    const mode = this.settings.get().library.hddMode;
    if (mode !== 'auto') return mode === 'on' ? 1 : 4;
    // Artwork is read from wherever the files are: be gentle if any library folder is a spinning disk.
    return drives.anyRotational() ? 1 : drives.allSolidState() ? 4 : 2;
  }

  cachePath(key: string, size: ArtSize): string {
    return join(this.paths.art, key.slice(0, 2), `${key}-${size}.jpg`);
  }

  async get(id: number, size: ArtSize, signal?: AbortSignal, wide = false): Promise<string | null> {
    if (signal?.aborted) return null;
    const row = this.repo.getRow(id);
    if (!row || row.art_src == null || row.art_key == null) return null;
    const key = String(row.art_key);
    const file = await this.cached(id, row, key, size, signal);
    if (!wide || !file || !(await this.needsFrame(row, file))) return file;
    // A tall poster in a wide card would be cut to a strip: show a frame of the video instead.
    const frame = await this.cached(id, { ...row, art_src: 'frame' }, `${key}-wide`, size, signal);
    return frame ?? file;
  }

  private async needsFrame(row: Row, file: string): Promise<boolean> {
    if (row.kind !== 'video' || row.art_src === 'frame' || !(Number(row.duration) > 0) || !(Number(row.width) > 0)) return false;
    try {
      const { width = 0, height = 0 } = await loadSharp()(file).metadata();
      return height > width;
    } catch {
      return false;
    }
  }

  /** The cached file for `key`, generated on first use. */
  private cached(id: number, row: Row, key: string, size: ArtSize, signal?: AbortSignal): Promise<string | null> {
    const out = this.cachePath(key, size);
    if (existsSync(out)) return Promise.resolve(out);
    if (signal?.aborted) return Promise.resolve(null);
    // A broken source is retried a few times, spaced out: a sleeping drive or a busy disk is not permanent.
    const failed = this.failures.get(key);
    if (failed && (failed.count >= MAX_ATTEMPTS || Date.now() - failed.at < RETRY_AFTER_MS)) return Promise.resolve(null);
    const flightKey = `${key}-${size}`;
    const flight = this.inflight.get(flightKey) ?? this.queue(flightKey, id, row, size, out);
    flight.waiting++;
    // Scrolling past a tile aborts its request. A job still in the queue is dropped once no request is waiting for it.
    signal?.addEventListener('abort', () => {
      if (--flight.waiting > 0 || flight.started || flight.dropped) return;
      flight.dropped = true;
      if (this.inflight.get(flightKey) === flight) this.inflight.delete(flightKey);
      flight.resolve(null);
    }, { once: true });
    return flight.promise;
  }

  /** Puts the generation of one artwork file on the queue. */
  private queue(flightKey: string, id: number, row: Row, size: ArtSize, out: string, background = false): Flight {
    let resolve!: (path: string | null) => void;
    const promise = new Promise<string | null>((r) => { resolve = r; });
    const flight: Flight = { promise, resolve, waiting: 0, started: false, dropped: false };
    this.inflight.set(flightKey, flight);
    // The stack is served from the end, so background work goes in at the front.
    this.stack[background ? 'unshift' : 'push']({
      aborted: () => flight.dropped,
      run: async () => {
        flight.started = true;
        try {
          resolve(await this.generate(id, row, size, out));
        } catch (err) {
          log.warn(`Artwork failed for #${id}:`, (err as Error).message);
          // A file that is not there was moved or renamed under us (or its drive is away): ask again next time.
          if (!/ENOENT|No such file or directory/i.test((err as Error).message)) {
            // By cache entry, so a failing wide frame does not block the poster it stands in for.
            const key = flightKey.slice(0, -(size.length + 1));
            this.failures.set(key, { count: (this.failures.get(key)?.count ?? 0) + 1, at: Date.now() });
          }
          resolve(null);
        } finally {
          if (this.inflight.get(flightKey) === flight) this.inflight.delete(flightKey);
        }
      }
    });
    this.pump();
    return flight;
  }

  /** Makes missing video frames ahead of time, behind anything a view is waiting for. */
  prewarm(ids: number[]): void {
    for (const id of ids) {
      const row = this.repo.getRow(id);
      if (!row || row.art_src !== 'frame' || row.art_key == null) continue;
      const out = this.cachePath(String(row.art_key), 'thumb');
      const flightKey = `${String(row.art_key)}-thumb`;
      if (existsSync(out) || this.inflight.has(flightKey) || this.failures.has(String(row.art_key))) continue;
      this.queue(flightKey, id, row, 'thumb', out, true);
    }
  }

  private pump(): void {
    while (this.active < this.concurrency() && this.stack.length) {
      const job = this.stack.pop()!;
      if (job.aborted()) continue;
      this.active++;
      job.run().finally(() => {
        this.active--;
        this.pump();
      });
    }
  }

  private async generate(id: number, row: Record<string, unknown>, size: ArtSize, out: string): Promise<string | null> {
    const src = String(row.art_src);
    let input: string | Buffer;
    if (src.startsWith('file:')) input = src.slice(5);
    else if (src === 'self') input = String(row.path);
    else if (src === 'frame') input = await this.extractFrame(row);
    else if (src.startsWith('apic:')) input = await this.extractAttachedPic(row, Number(src.slice(5)));
    else if (src === 'comic') input = await this.comicCover(row);
    else return null;

    await mkdir(join(out, '..'), { recursive: true });
    const tmp = `${out}.${process.pid}.tmp`;
    const dim = DIMENSIONS[size];
    try {
      await loadSharp()(input, { failOn: 'none', limitInputPixels: 1_000_000_000 })
        .rotate()
        .resize({ width: dim, height: dim, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#1c1c1e' })
        .jpeg({ quality: size === 'thumb' ? 80 : 88, mozjpeg: false })
        .toFile(tmp);
    } catch (err) {
      // sharp can't decode every format (BMP, ICO, animated oddities) — ffmpeg can.
      if (typeof input !== 'string' || !(await this.ffmpeg.available())) throw err;
      const buf = await this.ffmpeg.runBuffer(['-i', input, '-frames:v', '1', '-vf', `scale='min(${dim},iw)':-2`, '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '3', 'pipe:1']);
      await loadSharp()(buf).jpeg({ quality: 82 }).toFile(tmp);
    }
    await rename(tmp, out);
    return out;
  }

  private async extractFrame(row: Record<string, unknown>): Promise<Buffer> {
    const dur = Number(row.duration) || 0;
    const t = dur < 8 ? dur / 2 : Math.min(Math.max(dur * 0.1, 4), 900);
    // Seek before -i so only the needed part of the file is read (important on HDDs).
    const at = (sec: number) => this.ffmpeg.runBuffer(['-ss', sec.toFixed(2), '-i', String(row.path), '-frames:v', '1', '-an', '-sn', '-vf', "scale='min(1280,iw)':-2", '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '3', 'pipe:1'], 45_000);
    // Some files cannot be seeked (or report a wrong length): fall back to the first frame.
    const buf = await at(t).catch(() => null);
    return buf?.length ? buf : at(0);
  }

  private async extractAttachedPic(row: Record<string, unknown>, streamIndex: number): Promise<Buffer> {
    return this.ffmpeg.runBuffer(['-i', String(row.path), '-map', `0:${streamIndex}`, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '2', 'pipe:1'], 30_000);
  }

  private async comicCover(row: Record<string, unknown>): Promise<string | Buffer> {
    const path = String(row.path);
    if (String(row.ext) === '') {
      const names = (await readdir(path)).filter((n) => (IMAGE_EXTS as readonly string[]).includes(n.split('.').pop()!.toLowerCase())).sort(naturalCompare);
      if (!names[0]) throw new Error('Empty comic folder');
      return join(path, names[0]);
    }
    if (path.toLowerCase().endsWith('.pdf')) {
      const pdf = new PdfReader();
      try { return await pdf.render(path, Number(row.mtime_ms), 0, 640); } finally { pdf.close(); }
    }
    const zip = await ZipArchive.open(path);
    try {
      const pages = zip.entries.filter((e) => isComicPageName(e.name)).map((e) => e.name).sort(naturalCompare);
      if (!pages[0]) throw new Error('No pages in archive');
      return await zip.read(pages[0]);
    } finally {
      zip.close();
    }
  }

  /** Delete least-recently-used cached files until the cache fits within the configured budget. */
  async prune(): Promise<void> {
    const budget = this.settings.get().performance.thumbnailCacheMb * 1024 * 1024;
    const files: { path: string; size: number; at: number }[] = [];
    let total = 0;
    for (const dir of [this.paths.art, this.paths.sprites]) {
      let subs: string[] = [];
      try { subs = await readdir(dir); } catch { continue; }
      for (const sub of subs) {
        const sd = join(dir, sub);
        let names: string[] = [];
        try { names = await readdir(sd); } catch { names = [sub]; }
        for (const n of names) {
          const p = names[0] === sub && n === sub ? join(dir, sub) : join(sd, n);
          try {
            const st = await stat(p);
            if (!st.isFile()) continue;
            files.push({ path: p, size: st.size, at: Math.max(st.atimeMs, st.mtimeMs) });
            total += st.size;
          } catch { /* vanished */ }
        }
      }
    }
    if (total <= budget) return;
    const { unlink } = await import('node:fs/promises');
    files.sort((a, b) => a.at - b.at);
    for (const f of files) {
      if (total <= budget * 0.8) break;
      try { await unlink(f.path); total -= f.size; } catch { /* ignore */ }
    }
    log.info('Pruned artwork cache');
  }
}

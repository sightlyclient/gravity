import { createHash } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { MetaApplyResult, MetaApplyTarget, MetaCandidate, MetaEpisode, MetaEpisodeSync, MetaKind, MetaMatch, MetaProvider, MetaRunResult } from '@shared/metadata';
import type { Db } from '../db/database';
import type { LibraryRepo } from '../db/repo';
import type { AppPaths } from '../paths';
import type { SettingsStore } from '../settings-store';
import { logger } from '../log';
import { MetaHttp, type FetchFn } from './http';
import { checkTmdbKey, fetchAniListEpisodes, fetchTmdbSeason, fetchTmdbShow, searchAniList, searchMusicBrainz, searchTmdb, type ProviderEpisode, type TmdbShow } from './providers';
import { locateEpisode } from '@shared/episode-map';

const log = logger('meta');
/** Auto-match only accepts a candidate this close to the title; anything lower is left for "Fix Match". */
export const AUTO_THRESHOLD = 0.85;
/** Episode info older than this is re-fetched by "Match Now" (the HTTP cache still answers repeats for 7 days). */
const EPISODE_REFRESH_MS = 14 * 86_400_000;

/** An item auto-match could not place is looked up again after this long, or when the providers change. */
const SKIP_RETRY_MS = 30 * 86_400_000;
/** `meta_skip.sig` for a match the user removed: auto-match leaves that item alone for good. */
const REMOVED_BY_USER = 'user';

interface MatchRow { kind: string; key: string; provider: string; ext_id: string; title: string; year: number | null; plot: string | null; genres: string | null; poster: string | null; locked: number }

/** Online lookups, strictly opt-in. Matches are stored per show/movie/album and applied to media rows without touching files. */
export class MetadataService {
  private readonly http: MetaHttp;

  constructor(private readonly db: Db, private readonly repo: LibraryRepo, private readonly paths: AppPaths, private readonly settings: SettingsStore, fetchFn?: FetchFn, private readonly now: () => number = Date.now) {
    this.http = new MetaHttp(db, fetchFn, now);
  }

  private running: Promise<MetaRunResult> | null = null;

  private cfg() { return this.settings.get().metadata; }

  private requireEnabled(): void {
    if (!this.cfg().enabled) throw new Error('Online metadata is turned off. Enable it in Settings → Metadata.');
  }

  async search(kind: MetaKind, query: string, year?: number): Promise<MetaCandidate[]> {
    this.requireEnabled();
    const c = this.cfg();
    const q = query.trim();
    if (!q) return [];
    const jobs: Promise<MetaCandidate[]>[] = [];
    if (kind === 'series') {
      // TMDB first: it knows seasons, so it wins a tie.
      if (c.tmdb && c.tmdbKey) jobs.push(searchTmdb(this.http, c.tmdbKey, 'series', q, year, c.language));
      if (c.anilist) jobs.push(searchAniList(this.http, q));
    } else if (kind === 'movie') {
      if (c.tmdb && c.tmdbKey) jobs.push(searchTmdb(this.http, c.tmdbKey, 'movie', q, year, c.language));
    } else if (c.musicbrainz) {
      const [album, artist = ''] = q.split('\u0001');
      jobs.push(searchMusicBrainz(this.http, album!, artist));
    }
    const settled = await Promise.allSettled(jobs);
    const ok = settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
    if (ok.length === 0) {
      const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (failed) throw failed.reason as Error;
    }
    return ok.sort((a, b) => b.score - a.score);
  }

  matchFor(t: MetaApplyTarget): MetaMatch | null {
    const r = this.db.get<MatchRow>('SELECT * FROM meta_match WHERE kind = ? AND key = ?', [t.kind, t.key]);
    return r ? { provider: r.provider as MetaProvider, id: r.ext_id, title: r.title, year: r.year, plot: r.plot, genres: r.genres ? (JSON.parse(r.genres) as string[]) : [], poster: r.poster, locked: !!r.locked } : null;
  }

  clear(t: MetaApplyTarget): void {
    this.db.tx(() => {
      this.db.run('DELETE FROM meta_match WHERE kind = ? AND key = ?', [t.kind, t.key]);
      if (t.kind === 'series') {
        this.db.run('DELETE FROM meta_episode WHERE series_key = ?', [t.key]);
        this.db.run('DELETE FROM meta_still WHERE series_key = ?', [t.key]);
      }
      this.db.run('INSERT OR REPLACE INTO meta_skip (kind, key, sig, at) VALUES (?, ?, ?, ?)', [t.kind, t.key, REMOVED_BY_USER, this.now()]);
    });
  }

  /** Stored online episode info for a show (lower-cased series name). Readable offline and with lookups turned off. */
  episodesFor(seriesKey: string): MetaEpisode[] {
    return this.db.all<{ season: number; episode: number; title: string | null; plot: string | null; air_date: string | null }>(
      'SELECT season, episode, title, plot, air_date FROM meta_episode WHERE series_key = ? ORDER BY season, episode', [seriesKey.toLowerCase()]
    ).map((r) => ({ season: r.season, episode: r.episode, title: r.title, plot: r.plot, airDate: r.air_date }));
  }

  /**
   * Store the match, then write it onto the library rows. Manual picks are locked so auto-match never replaces them.
   * For a show, episode titles and summaries are fetched too; if that fails the match stands and `episodeError` says why.
   */
  async apply(t: MetaApplyTarget, c: MetaCandidate, opts: { locked?: boolean } = {}): Promise<MetaApplyResult> {
    this.requireEnabled();
    const locked = opts.locked ?? true;
    this.db.tx(() => {
      this.db.run(
        `INSERT OR REPLACE INTO meta_match (kind, key, provider, ext_id, title, year, plot, genres, poster, locked, matched_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [t.kind, t.key, c.provider, c.id, c.title, c.year ?? null, c.plot ?? null, JSON.stringify(c.genres), c.poster ?? null, locked ? 1 : 0, Date.now()]
      );
      // Episode info belongs to one match: a different show picked here must never keep showing the old show's titles.
      if (t.kind === 'series') {
        const other = this.db.get('SELECT 1 FROM meta_episode WHERE series_key = ? AND NOT (provider = ? AND ext_id = ?) LIMIT 1', [t.key, c.provider, c.id]);
        this.db.run('DELETE FROM meta_episode WHERE series_key = ? AND NOT (provider = ? AND ext_id = ?)', [t.key, c.provider, c.id]);
        if (other || c.provider !== 'tmdb') this.db.run('DELETE FROM meta_still WHERE series_key = ?', [t.key]);
      }
      this.db.run('DELETE FROM meta_skip WHERE kind = ? AND key = ?', [t.kind, t.key]);
    });
    const artKey = c.poster ? await this.downloadPoster(c) : null;
    const where = t.kind === 'series' ? "kind = 'video' AND series_key = ?" : t.kind === 'movie' ? "kind = 'video' AND id = ?" : "kind = 'audio' AND album_key = ?";
    const arg = t.kind === 'movie' ? Number(t.key) : t.key;
    const rows = this.db.all<{ id: number; art_src: string | null }>(`SELECT id, art_src FROM media WHERE ${where} AND missing = 0`, [arg]);
    const applied = this.db.tx(() => {
      for (const r of rows) {
        // Local artwork (folder.jpg, embedded covers) wins; the online poster only fills gaps and video-frame fallbacks.
        // A show's tall poster never replaces a wide video frame: shows are wide, and get TMDB's wide images below.
        if (artKey && this.replaceable(r.art_src, t.kind !== 'series')) this.repo.setArt(r.id, artKey.key, `file:${artKey.file}`);
        if (t.kind === 'movie') {
          this.db.run('UPDATE media SET plot = COALESCE(NULLIF(plot, \'\'), ?), year = COALESCE(year, ?), genre = COALESCE(NULLIF(genre, \'\'), ?) WHERE id = ?', [c.plot ?? null, c.year ?? null, c.genres.join(', ') || null, r.id]);
        } else if (t.kind === 'series') {
          this.db.run('UPDATE media SET year = COALESCE(year, ?), genre = COALESCE(NULLIF(genre, \'\'), ?) WHERE id = ?', [c.year ?? null, c.genres.join(', ') || null, r.id]);
        }
      }
      return rows.length;
    });
    if (t.kind !== 'series') return { rows: applied, episodes: null, episodeError: null };
    try {
      const episodes = await this.syncEpisodes(t.key);
      await this.applyShowArt(t.key);
      return { rows: applied, episodes, episodeError: null };
    } catch (err) {
      log.warn(`Episode info for "${c.title}" unavailable:`, (err as Error).message);
      return { rows: applied, episodes: null, episodeError: (err as Error).message };
    }
  }

  /**
   * Fetch episode titles and summaries for a matched show and store them. Only seasons present in the library are
   * requested. A season the provider fails on keeps whatever was stored for it; one the provider does not know is skipped.
   * Throws when nothing could be fetched (no match, provider off, no key, offline); otherwise reports what was stored.
   */
  async syncEpisodes(seriesKey: string): Promise<MetaEpisodeSync> {
    this.requireEnabled();
    const key = seriesKey.toLowerCase();
    const m = this.db.get<MatchRow>("SELECT * FROM meta_match WHERE kind = 'series' AND key = ?", [key]);
    if (!m) throw new Error('This show has no match yet. Use Fix Match first.');
    const c = this.cfg();
    const fetched = new Map<number, ProviderEpisode[]>();
    let failedSeasons = 0;
    let firstError: Error | null = null;

    let show: TmdbShow | null = null;
    const stills: { season: number; episode: number; url: string }[] = [];
    if (m.provider === 'tmdb') {
      if (!c.tmdb || !c.tmdbKey) throw new Error('TMDB is turned off or has no API key. Check Settings → Metadata.');
      const local = this.db.all<{ season: number; episode: number | null }>(
        "SELECT DISTINCT season, episode FROM media WHERE kind = 'video' AND vclass = 'episode' AND series_key = ? AND missing = 0 AND season IS NOT NULL ORDER BY season, episode", [key]
      );
      let badKey = false;
      const load = async (season: number) => {
        if (badKey || fetched.has(season)) return;
        try {
          const eps = await fetchTmdbSeason(this.http, c.tmdbKey, m.ext_id, season, c.language);
          if (eps) fetched.set(season, eps);
        } catch (err) {
          failedSeasons++;
          firstError ??= err as Error;
          badKey = /api key/i.test((err as Error).message); // a bad key fails every season; don't ask again
        }
      };
      for (const season of new Set(local.map((r) => r.season))) await load(season);
      // Only the wide image and the season sizes come from here, so a failure costs those two, not the episodes.
      if (!badKey) show = await fetchTmdbShow(this.http, c.tmdbKey, m.ext_id, c.language).catch(() => null);
      const extra: ProviderEpisode[] = [];
      for (const l of local) {
        if (l.episode == null) continue;
        const at = { season: l.season, episode: l.episode };
        let hit = locateEpisode(at, fetched, show?.seasons ?? []);
        if (hit && !hit.direct) await load(hit.season);
        hit = locateEpisode(at, fetched, show?.seasons ?? []);
        const e = hit && (hit.direct ?? fetched.get(hit.season)?.[hit.index]);
        if (!e) continue;
        if (e !== hit!.direct) extra.push({ ...e, ...at });
        if (e.still) stills.push({ ...at, url: e.still });
      }
      // Filed under the file's own numbering, which is how the library looks them up.
      for (const e of extra) {
        const list = fetched.get(e.season) ?? [];
        fetched.set(e.season, [...list.filter((x) => x.episode !== e.episode), e]);
      }
    } else if (m.provider === 'anilist') {
      if (!c.anilist) throw new Error('AniList is turned off. Check Settings → Metadata.');
      fetched.set(1, await fetchAniListEpisodes(this.http, m.ext_id));
    } else {
      throw new Error(`${m.provider} has no episode information.`);
    }
    if (fetched.size === 0 && firstError) throw firstError;

    const now = this.now();
    let episodes = 0;
    this.db.tx(() => {
      for (const [season, eps] of fetched) {
        this.db.run('DELETE FROM meta_episode WHERE series_key = ? AND season = ?', [key, season]);
        for (const e of eps) {
          this.db.run(
            'INSERT OR REPLACE INTO meta_episode (series_key, season, episode, provider, ext_id, title, plot, air_date, fetched_at) VALUES (?,?,?,?,?,?,?,?,?)',
            [key, e.season, e.episode, m.provider, m.ext_id, e.title, e.plot, e.airDate, now]
          );
          episodes++;
        }
      }
      for (const s of stills) this.db.run('INSERT OR REPLACE INTO meta_still (series_key, season, episode, url) VALUES (?,?,?,?)', [key, s.season, s.episode, s.url]);
      if (show) this.db.run('INSERT OR REPLACE INTO meta_still (series_key, season, episode, url) VALUES (?, -1, -1, ?)', [key, show.backdrop ?? '']);
    });
    return { seasons: fetched.size, episodes, failedSeasons };
  }

  private async downloadPoster(c: MetaCandidate): Promise<{ key: string; file: string } | null> {
    return this.downloadImage(c.poster!, `${c.provider}:${c.id}`);
  }

  private async downloadImage(url: string, id: string): Promise<{ key: string; file: string } | null> {
    const key = 'mt' + createHash('sha1').update(id).digest('hex').slice(0, 20);
    const dir = join(this.paths.art, 'online');
    const file = join(dir, `${key}.jpg`);
    if (existsSync(file)) return { key, file };
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: 'follow' });
      if (!res.ok) return null;
      await mkdir(dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, Buffer.from(await res.arrayBuffer()));
      await rename(tmp, file);
      return { key, file };
    } catch (err) {
      log.warn('Image download failed:', (err as Error).message);
      return null;
    }
  }

  /** Whether online art may go on a row with this art source. Sidecar and embedded art never is. */
  private replaceable(src: string | null, overFrame: boolean): boolean {
    return src == null || (overFrame && src === 'frame');
  }

  /**
   * Put TMDB's wide images on a show's episodes: the episode's own still, else the show's backdrop. They replace video
   * frames and earlier online art (including a tall poster), never local artwork. Also covers episodes added later.
   */
  private async applyShowArt(seriesKey: string): Promise<number> {
    const images = new Map(this.db.all<{ season: number; episode: number; url: string }>(
      'SELECT season, episode, url FROM meta_still WHERE series_key = ?', [seriesKey]).map((r) => [`${r.season}x${r.episode}`, r.url]));
    if (images.size === 0) return 0;
    const online = `file:${join(this.paths.art, 'online')}`;
    const rows = this.db.all<{ id: number; season: number | null; episode: number | null; art_src: string | null; art_key: string | null }>(
      "SELECT id, season, episode, art_src, art_key FROM media WHERE kind = 'video' AND series_key = ? AND missing = 0", [seriesKey]);
    let changed = 0;
    for (const r of rows) {
      if (!(r.art_src == null || r.art_src === 'frame' || r.art_src.startsWith(online))) continue;
      const url = images.get(`${r.season}x${r.episode}`) || images.get('-1x-1');
      if (!url) continue;
      const art = await this.downloadImage(url, url);
      if (!art || art.key === r.art_key) continue;
      this.repo.setArt(r.id, art.key, `file:${art.file}`);
      changed++;
    }
    return changed;
  }

  /** Episodes and movies added after their match was made get its artwork without being looked up again. */
  private async reapplyArt(): Promise<void> {
    const shows = this.db.all<{ key: string }>("SELECT DISTINCT series_key AS key FROM meta_still");
    for (const s of shows) await this.applyShowArt(s.key);
    const movies = this.db.all<{ id: number; provider: string; ext_id: string; poster: string }>(
      `SELECT v.id, m.provider, m.ext_id, m.poster FROM meta_match m JOIN media v ON m.kind = 'movie' AND v.id = CAST(m.key AS INTEGER)
       WHERE m.poster IS NOT NULL AND v.missing = 0 AND (v.art_src IS NULL OR v.art_src = 'frame')`);
    for (const m of movies) {
      const art = await this.downloadImage(m.poster, `${m.provider}:${m.ext_id}`);
      if (art) this.repo.setArt(m.id, art.key, `file:${art.file}`);
    }
  }

  /** True when a TMDB key is accepted, false when it is wrong. Sends nothing but the key. */
  async checkKey(tmdbKey: string): Promise<boolean> {
    return tmdbKey.trim() ? checkTmdbKey(this.http, tmdbKey.trim()) : false;
  }

  /** Background run after a scan or a settings change: does nothing unless both switches are on. */
  async autoMatchNew(): Promise<MetaRunResult | null> {
    const c = this.cfg();
    if (!c.enabled || !c.autoMatch) return null;
    return this.autoMatch({ retrySkipped: false });
  }

  /**
   * Match every show and movie that has no stored match yet, keeping only confident hits. One run at a time.
   * `retrySkipped` (the "Match Now" button) also looks up what an earlier run could not place.
   */
  async autoMatch(opts: { retrySkipped?: boolean } = {}): Promise<MetaRunResult> {
    this.requireEnabled();
    // Whoever arrives during a run waits for it, then does their own: it may have missed newly added files.
    while (this.running) await this.running.catch(() => undefined);
    this.running = this.runAutoMatch(opts.retrySkipped ?? true);
    try {
      return await this.running;
    } finally {
      this.running = null;
    }
  }

  private async runAutoMatch(retrySkipped: boolean): Promise<MetaRunResult> {
    const res: MetaRunResult = { matched: 0, skipped: 0, failed: 0, episodes: 0 };
    const c = this.cfg();
    const tmdb = c.tmdb && !!c.tmdbKey;
    const sig = [tmdb ? 'tmdb' : '', c.anilist ? 'anilist' : '', c.language].join(',');
    const tried = new Map(this.db.all<{ kind: string; key: string; sig: string; at: number }>('SELECT * FROM meta_skip').map((r) => [`${r.kind}:${r.key}`, r]));
    const due = (kind: MetaKind, key: string) => {
      const s = tried.get(`${kind}:${key}`);
      if (!s || retrySkipped) return true;
      return s.sig !== REMOVED_BY_USER && (s.sig !== sig || this.now() - Number(s.at) > SKIP_RETRY_MS);
    };
    // A show AniList matched on its own is looked up again once TMDB is available: AniList has no later seasons.
    const upgrade = tmdb ? "AND NOT (provider = 'anilist' AND locked = 0)" : '';
    const shows = this.db.all<{ key: string; name: string; year: number | null }>(
      `SELECT series_key AS key, MIN(series) AS name, MIN(year) AS year FROM media WHERE kind = 'video' AND series IS NOT NULL AND missing = 0 AND vclass = 'episode'
       AND series_key NOT IN (SELECT key FROM meta_match WHERE kind = 'series' ${upgrade}) GROUP BY series_key`);
    const movies = this.db.all<{ key: string; name: string; year: number | null }>(
      `SELECT CAST(id AS TEXT) AS key, title AS name, year FROM media WHERE kind = 'video' AND vclass = 'movie' AND missing = 0 AND CAST(id AS TEXT) NOT IN (SELECT key FROM meta_match WHERE kind = 'movie')`);
    const todo: [MetaKind, { key: string; name: string; year: number | null }][] = [...shows.map((s) => ['series', s] as [MetaKind, typeof s]), ...movies.map((m) => ['movie', m] as [MetaKind, typeof m])];
    let streak = 0;
    for (const [kind, item] of todo) {
      // No provider can answer for a movie without a TMDB key, so there is nothing to remember about it.
      if (kind === 'movie' && !tmdb) { res.skipped++; continue; }
      if (!due(kind, item.key)) continue;
      try {
        const old = this.matchFor({ kind, key: item.key });
        const found = await this.search(kind, item.name, item.year ?? undefined);
        const best = old ? found.find((f) => f.provider === 'tmdb') : found[0];
        // The user may have picked a match while we were asking.
        if (this.matchFor({ kind, key: item.key })?.locked) continue;
        if (!best || best.score < AUTO_THRESHOLD) {
          this.db.run('INSERT OR REPLACE INTO meta_skip (kind, key, sig, at) VALUES (?, ?, ?, ?)', [kind, item.key, sig, this.now()]);
          if (!old) res.skipped++;
          continue;
        }
        await this.apply({ kind, key: item.key }, best, { locked: false });
        res.matched++;
        streak = 0;
      } catch (err) {
        log.warn(`Match failed for "${item.name}":`, (err as Error).message);
        res.failed++;
        // A key problem, being offline, or a provider still refusing after the retries: the rest match on the next run.
        if (/key|turned off|responded 429/i.test((err as Error).message) || ++streak >= 3) break;
      }
    }
    await this.refreshEpisodes(res);
    await this.reapplyArt();
    return res;
  }

  /**
   * Fill in episode info for shows that were matched before it existed, refresh stale info, and pick up a season added
   * to the library since. Uses the stored match, locked or not; it never searches again or changes a match.
   */
  private async refreshEpisodes(res: MetaRunResult): Promise<void> {
    const due = this.db.all<{ key: string; title: string }>(
      `SELECT m.key, m.title FROM meta_match m
       WHERE m.kind = 'series' AND m.provider IN ('tmdb', 'anilist')
         AND EXISTS (SELECT 1 FROM media v WHERE v.kind = 'video' AND v.vclass = 'episode' AND v.missing = 0 AND v.series_key = m.key)
         AND (NOT EXISTS (SELECT 1 FROM meta_episode e WHERE e.series_key = m.key)
           OR (SELECT MIN(e.fetched_at) FROM meta_episode e WHERE e.series_key = m.key) < ?
           OR (m.provider = 'tmdb' AND EXISTS (SELECT 1 FROM media v WHERE v.kind = 'video' AND v.vclass = 'episode' AND v.missing = 0 AND v.series_key = m.key AND v.season IS NOT NULL
                 AND NOT EXISTS (SELECT 1 FROM meta_episode e WHERE e.series_key = m.key AND e.season = v.season)))
           OR (m.provider = 'tmdb' AND NOT EXISTS (SELECT 1 FROM meta_still s WHERE s.series_key = m.key AND s.season = -1))
           OR (m.provider = 'tmdb' AND (SELECT MIN(e.fetched_at) FROM meta_episode e WHERE e.series_key = m.key) < ?
                 AND EXISTS (SELECT 1 FROM media v WHERE v.kind = 'video' AND v.vclass = 'episode' AND v.missing = 0 AND v.series_key = m.key AND v.episode IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM meta_episode e WHERE e.series_key = m.key AND e.season = v.season AND e.episode = v.episode))))`,
      [this.now() - EPISODE_REFRESH_MS, this.now() - 86_400_000]
    );
    let streak = 0;
    for (const show of due) {
      try {
        await this.syncEpisodes(show.key);
        res.episodes++;
        streak = 0;
      } catch (err) {
        log.warn(`Episode info for "${show.title}" failed:`, (err as Error).message);
        res.failed++;
        // A bad key, a disabled provider or being offline will fail every remaining show the same way.
        if (/api key|turned off/i.test((err as Error).message) || ++streak >= 3) break;
      }
    }
  }
}

/**
 * Cover art for Discord. Discord downloads images itself, so only public https URLs work — a local
 * folder.jpg or embedded cover can't be shown without uploading it somewhere, which Gravity never does.
 *
 * Order: the poster already stored by an online metadata match, then (if `lookupArtwork` is on) a keyless
 * search: iTunes for music, films and TV, AniList for anime, TMDB when the user has set up a key.
 */
import type { Settings } from '@shared/settings';
import type { PresenceKind } from '@shared/presence';
import type { Db } from '../db/database';
import { MetaHttp, type FetchFn } from '../metadata/http';
import { searchAniList, searchTmdb, titleScore } from '../metadata/providers';

export interface ArtworkSubject {
  kind: PresenceKind;
  mediaId: number;
  /** `vclass` of a video; home videos ("clip") are never looked up. */
  clip: boolean;
  title: string;
  year: number | null;
  series: string | null;
  seriesKey: string | null;
  season: number | null;
  artist: string | null;
  album: string | null;
  albumKey: string | null;
}

/** Shared by every track of an album and every episode of a season, so each is looked up once. */
export function artworkKey(s: ArtworkSubject): string {
  if (s.kind === 'episode') return `series:${s.seriesKey}:${s.season ?? ''}`;
  if (s.kind === 'music') return s.album ? `album:${s.albumKey}` : `track:${s.mediaId}`;
  return `movie:${s.mediaId}`;
}

const ITUNES = 'https://itunes.apple.com/search';
const DAY = 86_400_000;
const CLOSE = 0.85;

interface ItunesItem { artistName?: string; collectionName?: string; trackName?: string; releaseDate?: string; artworkUrl100?: string }

/** "Album (Deluxe Edition)" and "Show, Season 2" still mean "Album" and "Show". */
const plain = (s: string) => s.replace(/\s*[([][^)\]]*[)\]]/g, '').replace(/,?\s*season\s+\d+.*$/i, '').trim();
const big = (url: string) => url.replace(/\/\d+x\d+(bb)?\.(jpg|png)$/, '/600x600bb.jpg');

export class PresenceArtwork {
  private readonly http: MetaHttp;

  constructor(private readonly db: Db, private readonly settings: () => Settings, private readonly fetchFn: FetchFn = (u, i) => fetch(u, i), now: () => number = Date.now) {
    this.http = new MetaHttp(db, fetchFn, now);
  }

  /** Resolves to null when there is no cover; rejects only when a lookup failed and is worth retrying later. */
  async resolve(s: ArtworkSubject): Promise<string | null> {
    const stored = this.stored(s);
    if (stored && (await this.reachable(stored))) return stored;
    if (s.clip || !this.settings().presence.lookupArtwork) return null;
    if (s.kind === 'music') return this.music(s);
    return s.kind === 'episode' ? this.show(s) : this.movie(s);
  }

  private stored(s: ArtworkSubject): string | null {
    const [kind, key] = s.kind === 'episode' ? ['series', s.seriesKey] : s.kind === 'music' ? ['album', s.albumKey] : ['movie', String(s.mediaId)];
    if (!key) return null;
    const row = this.db.get<{ poster: string | null }>('SELECT poster FROM meta_match WHERE kind = ? AND key = ?', [kind!, key]);
    return row?.poster?.startsWith('https://') ? row.poster : null;
  }

  /** Cover Art Archive links are built from a release id and many releases have no cover, so check first. */
  private async reachable(url: string): Promise<boolean> {
    if (!url.startsWith('https://coverartarchive.org/')) return true;
    const res = await this.fetchFn(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(10_000) });
    return res.ok;
  }

  private async itunes(params: Record<string, string>): Promise<ItunesItem[]> {
    const url = `${ITUNES}?${new URLSearchParams({ limit: '10', ...params })}`;
    // Apple allows about 20 searches a minute.
    const res = await this.http.json<{ results?: ItunesItem[] }>(url, { gapMs: 3000, ttlMs: 30 * DAY });
    return (res.results ?? []).filter((r) => !!r.artworkUrl100);
  }

  private async music(s: ArtworkSubject): Promise<string | null> {
    const name = s.album ?? s.title;
    const artist = s.artist ?? '';
    // Without an artist a title match means little: "Greatest Hits" is everyone's album.
    if (!name || !artist) return null;
    const hits = await this.itunes({ term: `${artist} ${plain(name)}`, media: 'music', entity: s.album ? 'album' : 'song' });
    const hit = hits.find((r) => titleScore(plain(name), plain((s.album ? r.collectionName : r.trackName) ?? '')) >= CLOSE && titleScore(artist, r.artistName ?? '') >= 0.5);
    return hit ? big(hit.artworkUrl100!) : null;
  }

  /** The first provider with an answer wins. One failing doesn't stop the next; the failure only surfaces if none answers. */
  private async first(jobs: (() => Promise<string | null>)[]): Promise<string | null> {
    let failure: Error | null = null;
    for (const job of jobs) {
      try {
        const url = await job();
        if (url) return url;
      } catch (err) {
        failure ??= err as Error;
      }
    }
    if (failure) throw failure;
    return null;
  }

  private async tmdb(kind: 'movie' | 'series', title: string, year: number | null, min: number): Promise<string | null> {
    const { metadata } = this.settings();
    if (!metadata.enabled || !metadata.tmdb || !metadata.tmdbKey) return null;
    const hits = await searchTmdb(this.http, metadata.tmdbKey, kind, title, year ?? undefined, metadata.language);
    return hits.find((c) => c.score >= min && c.poster && (!year || !c.year || Math.abs(c.year - year) <= 1))?.poster ?? null;
  }

  private async show(s: ArtworkSubject): Promise<string | null> {
    const name = s.series;
    if (!name) return null;
    return this.first([
      () => this.tmdb('series', name, null, CLOSE),
      async () => {
        const hits = (await this.itunes({ term: name, media: 'tvShow', entity: 'tvSeason' })).filter((r) => titleScore(name, plain(r.artistName ?? '')) >= CLOSE);
        const hit = hits.find((r) => new RegExp(`season\\s+${s.season ?? 1}\\b`, 'i').test(r.collectionName ?? '')) ?? hits[0];
        return hit ? big(hit.artworkUrl100!) : null;
      },
      // Anime only, so anything short of the exact title could be a namesake of a live-action show. A subtitle is
      // allowed: files say "Mushoku Tensei", AniList "Mushoku Tensei: Jobless Reincarnation".
      async () => (await searchAniList(this.http, name)).find((c) => c.poster && (c.score === 1 || titleScore(name, c.title.split(':')[0]!) === 1))?.poster ?? null
    ]);
  }

  private async movie(s: ArtworkSubject): Promise<string | null> {
    // With no year to tell remakes apart, only the exact title will do.
    const min = s.year ? CLOSE : 1;
    return this.first([
      () => this.tmdb('movie', s.title, s.year, min),
      async () => {
        const hits = await this.itunes({ term: s.title, media: 'movie', entity: 'movie' });
        const hit = hits.find((r) => titleScore(s.title, plain(r.trackName ?? '')) >= min && (!s.year || !r.releaseDate || Math.abs(Number(r.releaseDate.slice(0, 4)) - s.year) <= 1));
        return hit ? big(hit.artworkUrl100!) : null;
      }
    ]);
  }
}

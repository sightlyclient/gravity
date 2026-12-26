/**
 * Music-only logic: radio, a shuffle that keeps one artist's tracks apart, and mixes built from listening history.
 * Pure functions over MediaItem lists, so the renderer and the main process can share them.
 */
import type { MediaItem } from './types';

export interface ShuffleTrack { artist: string | null; albumArtist: string | null; album: string | null }

export interface Mix { id: string; title: string; subtitle: string; items: MediaItem[]; artIds: number[] }

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MIN_MIX_TRACKS = 5;
const MAX_GENRE_MIXES = 4;
const MAX_DECADE_MIXES = 4;
const ART_COUNT = 4;
const ARTIST_CAP = 3;
const RECENT_PLAY_MS = 3 * HOUR;
const REDISCOVER_AFTER_MS = 60 * DAY;
/** How far a track may drift from its even slot, as a share of the slot: enough to vary the order, not to bunch an artist. */
const JITTER = 0.3;

/** Genre tags often hold several genres in one field ("Rock; Indie"). */
export function splitGenres(genre: string | null | undefined): string[] {
  if (!genre) return [];
  return genre.split(';').map((g) => g.trim()).filter((g) => g.length > 0);
}

/**
 * A random order in which each artist's tracks are spread apart. `first`, when it is one of `items`, opens the list.
 */
export function smartShuffle<T extends ShuffleTrack>(items: readonly T[], opts?: { first?: T; rng?: () => number }): T[] {
  const rng = opts?.rng ?? Math.random;
  const first = opts?.first;
  // Matched by reference: a copy of `first` that is not in the list is ignored rather than duplicated.
  const at = first === undefined ? -1 : items.indexOf(first);
  const rest = items.filter((_, i) => i !== at);
  shuffleInPlace(rest, rng);
  const placed = spreadByArtist(rest, rng);
  if (first === undefined || at < 0) return placed;
  // Rotating a spread list keeps every artist's spacing; it only moves where the list starts.
  // Start on another artist so the top of the list never has the same artist twice in a row.
  const firstKey = groupKey(first);
  const r = placed.findIndex((t) => firstKey === null || groupKey(t) !== firstKey);
  const body = r > 0 ? [...placed.slice(r), ...placed.slice(0, r)] : placed;
  return [first, ...body];
}

/** Radio: tracks that sound like `seeds`, in shuffled order. The seeds themselves are never returned. */
export function similarTracks(
  seeds: readonly MediaItem[],
  library: readonly MediaItem[],
  opts?: { count?: number; exclude?: ReadonlySet<number>; rng?: () => number; now?: number }
): MediaItem[] {
  const count = opts?.count ?? 25;
  const rng = opts?.rng ?? Math.random;
  const now = opts?.now ?? Date.now();
  const exclude = opts?.exclude;
  const seedIds = new Set(seeds.map((s) => s.id));
  const profile = profileOf(seeds);

  const ranked = library
    .filter((m) => m.kind === 'audio' && !m.missing && !seedIds.has(m.id) && !exclude?.has(m.id))
    // The jitter is what makes two radio sessions from the same seeds differ.
    .map((track) => ({ track, score: radioScore(track, profile, now) + rng() * 2 }))
    .sort((a, b) => b.score - a.score || a.track.id - b.track.id);

  const picked: MediaItem[] = [];
  const overCap: MediaItem[] = [];
  const perArtist = new Map<string, number>();
  for (const { track } of ranked) {
    if (picked.length >= count) break;
    const key = groupKey(track);
    if (key !== null) {
      const taken = perArtist.get(key) ?? 0;
      if (taken >= ARTIST_CAP) {
        overCap.push(track);
        continue;
      }
      perArtist.set(key, taken + 1);
    }
    picked.push(track);
  }
  // Only a small library gets here. The artists over the cap fill the gap rather than leave the radio short.
  for (const track of overCap) {
    if (picked.length >= count) break;
    picked.push(track);
  }
  return smartShuffle(picked, { rng });
}

/**
 * Mixes built from the library, in display order. Each is capped at `size`, and a mix with fewer than
 * five tracks is left out, since a handful of songs reads as a glitch rather than a mix.
 */
export function buildMixes(library: readonly MediaItem[], opts?: { now?: number; rng?: () => number; size?: number }): Mix[] {
  const now = opts?.now ?? Date.now();
  const rng = opts?.rng ?? Math.random;
  const size = opts?.size ?? 50;
  const audio = library.filter((m) => m.kind === 'audio' && !m.missing);
  const cap = (list: MediaItem[]) => list.slice(0, size);
  // Cut after shuffling, so the cut is a random sample rather than the library's sort order.
  const shuffled = (list: MediaItem[]) => cap(smartShuffle(list, { rng }));

  const mixes: Mix[] = [];
  const add = (id: string, title: string, items: MediaItem[]): boolean => {
    if (items.length < MIN_MIX_TRACKS) return false;
    mixes.push({ id, title, subtitle: subtitleFor(items), items, artIds: artIdsFor(items) });
    return true;
  };

  add('favorites', 'Favourites Mix', shuffled(audio.filter((m) => m.favorite)));
  add('heavy', 'Heavy Rotation', cap(
    audio.filter((m) => m.playCount > 0)
      .sort((a, b) => b.playCount - a.playCount || (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0) || a.id - b.id)
  ));

  const cutoff = now - REDISCOVER_AFTER_MS;
  const rediscover = audio
    .filter((m) => (m.lastPlayedAt === null || m.lastPlayedAt < cutoff) && (m.playCount > 0 || m.lastPlayedAt !== null || m.favorite))
    // Longest untouched first, so the cap keeps the tracks most in need of a replay. A favourite never played counts as untouched.
    .sort((a, b) => (a.lastPlayedAt ?? 0) - (b.lastPlayedAt ?? 0) || a.id - b.id);
  add('rediscover', 'Rediscover', smartShuffle(cap(rediscover), { rng }));

  add('fresh', 'New to Your Library', cap([...audio].sort((a, b) => b.addedAt - a.addedAt || a.id - b.id)));
  add('unplayed', 'Never Played', shuffled(audio.filter((m) => m.playCount === 0 && m.lastPlayedAt === null)));

  let genreMixes = 0;
  for (const g of byGenre(audio)) {
    if (genreMixes >= MAX_GENRE_MIXES) break;
    if (add(`genre:${g.name}`, `${g.name} Mix`, shuffled(g.items))) genreMixes++;
  }
  let decadeMixes = 0;
  for (const d of byDecade(audio)) {
    if (decadeMixes >= MAX_DECADE_MIXES) break;
    if (add(`decade:${d.decade}`, `${d.decade}s Mix`, shuffled(d.items))) decadeMixes++;
  }
  return mixes;
}

interface SeedProfile { artists: Set<string>; genres: Set<string>; albums: Set<string>; years: Set<number> }

function profileOf(seeds: readonly MediaItem[]): SeedProfile {
  const p: SeedProfile = { artists: new Set(), genres: new Set(), albums: new Set(), years: new Set() };
  for (const s of seeds) {
    namesOf(s).forEach((n) => p.artists.add(n));
    splitGenres(s.genre).forEach((g) => p.genres.add(g.toLowerCase()));
    const album = albumKey(s);
    if (album !== null) p.albums.add(album);
    if (s.year !== null) p.years.add(s.year);
  }
  return p;
}

/** Relatedness to the seeds, before jitter. The weights set the order: artist, then genre, then the small signals. */
function radioScore(m: MediaItem, p: SeedProfile, now: number): number {
  let score = 0;
  if (namesOf(m).some((n) => p.artists.has(n))) score += 4;
  if (splitGenres(m.genre).some((g) => p.genres.has(g.toLowerCase()))) score += 3;
  const album = albumKey(m);
  if (album !== null && p.albums.has(album)) score += 1;
  if (m.year !== null && nearYear(p.years, m.year)) score += 1;
  if (m.favorite) score += 0.5;
  score += 0.5 * (Math.min(m.playCount, 10) / 10) + 0.5 * (m.rating / 5);
  // A track heard in the last few hours sinks below anything related, so radio does not replay what is on.
  if (m.lastPlayedAt !== null && now - m.lastPlayedAt < RECENT_PLAY_MS) score -= 3;
  return score;
}

function nearYear(years: ReadonlySet<number>, year: number): boolean {
  for (let y = year - 5; y <= year + 5; y++) if (years.has(y)) return true;
  return false;
}

/** Each artist name a track can be found under, lowercased, so a featured artist still matches. */
function namesOf(t: MediaItem): string[] {
  return [t.albumArtist, t.artist].map((s) => s?.trim().toLowerCase() ?? '').filter((s) => s !== '');
}

/** Album artist when tagged: it stays the same across features and compilations. Otherwise the track artist. */
function artistOf(t: ShuffleTrack): string {
  return t.albumArtist?.trim() || t.artist?.trim() || '';
}

/** The key that decides "same artist". Null when a track has neither an artist nor an album to go on. */
function groupKey(t: ShuffleTrack): string | null {
  return (artistOf(t) || t.album?.trim() || '').toLowerCase() || null;
}

function albumKey(t: MediaItem): string | null {
  const album = t.album?.trim();
  return album ? `${artistOf(t).toLowerCase()}\u0000${album.toLowerCase()}` : null;
}

function shuffleInPlace<T>(list: T[], rng: () => number): void {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
}

/** Wraps a position onto the list. Wrapping rather than clamping keeps a track equally likely to be due anywhere. */
const wrap = (x: number, n: number) => ((x % n) + n) % n;

/** Tracks grouped by artist. A track with no artist or album is a group of one, so unknowns never count as one artist. */
function artistGroups<T extends ShuffleTrack>(items: readonly T[]): T[][] {
  const groups: T[][] = [];
  const byKey = new Map<string, T[]>();
  for (const t of items) {
    const key = groupKey(t);
    if (key === null) {
      groups.push([t]);
      continue;
    }
    let group = byKey.get(key);
    if (!group) {
      group = [];
      byKey.set(key, group);
      groups.push(group);
    }
    group.push(t);
  }
  return groups;
}

interface Lane<T> { tracks: T[]; dues: number[]; next: number }

/**
 * Each artist's tracks get evenly spaced due positions (random phase, a little jitter), and the list is filled in due order.
 * When the next due track is by the artist just played, the one after it goes first, so an artist with many tracks is
 * pushed apart as far as its share allows. Lone tracks share one even schedule, so they fill the gaps the artists leave.
 */
function spreadByArtist<T extends ShuffleTrack>(items: readonly T[], rng: () => number): T[] {
  const n = items.length;
  const groups = artistGroups(items);
  // Random dues for lone tracks would leave uneven gaps, and a big artist's tracks would touch in the wide ones.
  const lones = groups.filter((g) => g.length === 1).length;
  const lonePhase = rng();
  let loneCount = 0;
  const lanes: Lane<T>[] = groups.map((tracks) => {
    if (tracks.length === 1) {
      const slot = loneCount++;
      const due = wrap((slot + lonePhase + (rng() - 0.5) * JITTER) * (n / lones), n);
      return { tracks, dues: [due], next: 0 };
    }
    const gap = n / tracks.length;
    const phase = rng();
    const dues = tracks.map((_, j) => wrap((j + phase + (rng() - 0.5) * JITTER) * gap, n)).sort((a, b) => a - b);
    return { tracks, dues, next: 0 };
  });

  // Min-heap of lane indices, ordered by the due position of each lane's next track.
  const heap: number[] = [];
  const due = (lane: number) => lanes[lane].dues[lanes[lane].next];
  const before = (a: number, b: number) => due(a) < due(b) || (due(a) === due(b) && a < b);
  const push = (lane: number) => {
    heap.push(lane);
    let i = heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!before(heap[i], heap[parent])) break;
      [heap[i], heap[parent]] = [heap[parent], heap[i]];
      i = parent;
    }
  };
  const pop = (): number => {
    const top = heap[0];
    const last = heap.pop() as number;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && before(heap[l], heap[m])) m = l;
        if (r < heap.length && before(heap[r], heap[m])) m = r;
        if (m === i) break;
        [heap[i], heap[m]] = [heap[m], heap[i]];
        i = m;
      }
    }
    return top;
  };

  lanes.forEach((_, lane) => push(lane));
  const out: T[] = [];
  let prev = -1;
  while (heap.length > 0) {
    let lane = pop();
    if (lane === prev && heap.length > 0) {
      // Same artist as the track just placed: take the next due artist, and leave this one due.
      const other = pop();
      push(lane);
      lane = other;
    }
    const l = lanes[lane];
    out.push(l.tracks[l.next]);
    l.next++;
    if (l.next < l.tracks.length) push(lane);
    prev = lane;
  }
  return out;
}

/** Genres by track count, most common first. A track counts once per genre however often the tag repeats it. */
function byGenre(audio: MediaItem[]): { name: string; items: MediaItem[] }[] {
  const groups = new Map<string, { name: string; items: MediaItem[] }>();
  for (const m of audio) {
    const seen = new Set<string>();
    for (const name of splitGenres(m.genre)) {
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const group = groups.get(key);
      if (group) group.items.push(m);
      else groups.set(key, { name, items: [m] });
    }
  }
  return [...groups.values()].sort((a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name));
}

function byDecade(audio: MediaItem[]): { decade: number; items: MediaItem[] }[] {
  const groups = new Map<number, MediaItem[]>();
  for (const m of audio) {
    if (m.year === null || m.year <= 0) continue;
    const decade = Math.floor(m.year / 10) * 10;
    const items = groups.get(decade);
    if (items) items.push(m);
    else groups.set(decade, [m]);
  }
  return [...groups]
    .map(([decade, items]) => ({ decade, items }))
    .sort((a, b) => b.items.length - a.items.length || a.decade - b.decade);
}

/** Cover art from distinct albums, in play order. A track with no album counts as its own album. */
function artIdsFor(items: MediaItem[]): number[] {
  const seen = new Set<string>();
  const ids: number[] = [];
  for (const m of items) {
    if (!m.hasArt) continue;
    const album = albumKey(m);
    if (album !== null) {
      if (seen.has(album)) continue;
      seen.add(album);
    }
    ids.push(m.id);
    if (ids.length === ART_COUNT) break;
  }
  return ids;
}

/** "42 songs · Daft Punk, Justice and more": the two most frequent artists, with a tail when there are more. */
function subtitleFor(items: MediaItem[]): string {
  const artists = new Map<string, { name: string; tracks: number }>();
  for (const m of items) {
    const name = artistOf(m);
    if (name === '') continue;
    const entry = artists.get(name.toLowerCase());
    if (entry) entry.tracks++;
    else artists.set(name.toLowerCase(), { name, tracks: 1 });
  }
  const top = [...artists.values()]
    .sort((a, b) => b.tracks - a.tracks || a.name.localeCompare(b.name))
    .map((a) => a.name);
  const songs = `${items.length} songs`;
  if (top.length === 0) return songs;
  return `${songs} · ${top.slice(0, 2).join(', ')}${top.length > 2 ? ' and more' : ''}`;
}

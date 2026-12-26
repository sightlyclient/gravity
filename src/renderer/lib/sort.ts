import type { MediaItem, Playlist, SortKey } from '@shared/types';
import { naturalCompare } from '@shared/natural-sort';

/** Volume, then chapter, then natural file order. */
export function compareComicItems(a: MediaItem, b: MediaItem): number {
  return (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0) || naturalCompare(a.fileName, b.fileName);
}

/** Sort keys the album query understands; anything else falls back to the title. */
export type AlbumSortKey = 'title' | 'artist' | 'added' | 'year' | 'played';
export function albumSortKey(key: SortKey): AlbumSortKey {
  return key === 'name' ? 'artist' : key === 'added' || key === 'year' || key === 'played' ? key : 'title';
}

/** Sort keys the series query understands. */
export type SeriesSortKey = 'title' | 'added' | 'played';
export function seriesSortKey(key: SortKey): SeriesSortKey {
  return key === 'added' || key === 'played' ? key : 'title';
}

/** Playlists carry no play history, so "Recently Added" is when they were created. */
export function sortPlaylists(list: Playlist[], key: SortKey, desc: boolean): Playlist[] {
  const out = [...list].sort((a, b) => {
    const c = key === 'added' ? a.createdAt - b.createdAt : key === 'duration' ? a.durationSec - b.durationSec : naturalCompare(a.name, b.name);
    return c || a.id - b.id;
  });
  return desc ? out.reverse() : out;
}

/** One collator for the view sorts: numeric runs compare as numbers ("Episode 2" before "Episode 10"). */
const titleCollator = new Intl.Collator(undefined, { numeric: true });

/**
 * Sorts by a numeric or text key, ties broken by title. Keys and titles are computed once per item, not inside the
 * comparator. The order is that of `a.localeCompare(b, undefined, { numeric: true })`; `desc` reverses the finished list,
 * ties included, as the views always have.
 */
export function sortByKey<T>(items: readonly T[], keyOf: (item: T) => number | string, titleOf: (item: T) => string, desc: boolean): T[] {
  const keyed = items.map((item) => ({ item, key: keyOf(item), title: titleOf(item) }));
  keyed.sort((a, b) => {
    const c = typeof a.key === 'string' ? titleCollator.compare(a.key, b.key as string) : (a.key as number) - (b.key as number);
    return c || titleCollator.compare(a.title, b.title);
  });
  const out = keyed.map((k) => k.item);
  return desc ? out.reverse() : out;
}

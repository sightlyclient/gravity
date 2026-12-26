import { Music2, Play, Shuffle, Tags } from 'lucide-react';
import { useMemo } from 'react';
import { formatDuration } from '@shared/format';
import { invoke } from '../../api';
import { Mosaic } from '../../components/Artwork';
import { CardShell } from '../../components/cards';
import { DetailHeader } from '../../components/DetailHeader';
import { PageHeader } from '../../components/layout';
import { TrackTable } from '../../components/TrackTable';
import { Button, EmptyState, Icon, Spinner } from '../../components/ui';
import { useLibraryQuery } from '../../lib/hooks';
import { useMusic } from '../../state/music';
import { navigate } from '../../state/router';
import { plural } from './format';

/** A pleasant two-tone gradient that is always the same for the same genre name. */
export function genreGradient(name: string): string {
  let h = 2166136261; // FNV-1a over the lower-cased name
  for (const ch of name.toLowerCase()) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0;
  const hue = h % 360;
  const hue2 = (hue + 24 + ((h >>> 9) % 56)) % 360;
  return `linear-gradient(135deg, hsl(${hue} 64% 48%), hsl(${hue2} 58% 28%))`;
}

export function GenreTile({ name, className = '' }: { name: string; className?: string }) {
  return (
    <div className={`genre-tile ${className}`} style={{ background: genreGradient(name) }} aria-hidden="true">
      <Icon as={Music2} size={40} strokeWidth={1.3} className="genre-tile__icon" />
      <span className="genre-tile__name">{name}</span>
    </div>
  );
}

/**
 * The library lists genres by exact spelling, but a genre query matches them case-insensitively. Merge the
 * spellings, so each card's count is the number of songs its page actually shows. The most common spelling names it.
 */
function mergeGenres(list: readonly { name: string; count: number }[]): { name: string; count: number }[] {
  const byKey = new Map<string, { name: string; count: number; bestCount: number }>();
  for (const g of list) {
    const key = g.name.toLowerCase();
    const cur = byKey.get(key);
    if (!cur) byKey.set(key, { name: g.name, count: g.count, bestCount: g.count });
    else {
      cur.count += g.count;
      if (g.count > cur.bestCount) { cur.name = g.name; cur.bestCount = g.count; }
    }
  }
  return [...byKey.values()].map(({ name, count }) => ({ name, count }));
}

export function GenresTab() {
  const { data: facets } = useLibraryQuery(() => invoke('library:facets', 'audio'), []);
  const genres = useMemo(
    () => mergeGenres(facets?.genres ?? []).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })),
    [facets]
  );

  if (!facets) return <div className="page-loading"><Spinner size={22} /></div>;
  if (genres.length === 0) {
    return <EmptyState icon={Tags} title="No genres yet" message="Genres come from the tags in your music files. Songs without a genre tag still appear under Albums and Artists." />;
  }
  return (
    <div className="genre-grid">
      {genres.map((g) => (
        <CardShell
          key={g.name} title={g.name} subtitle={plural(g.count, 'song')}
          art={<GenreTile name={g.name} />}
          onOpen={() => navigate({ name: 'genre', key: g.name })}
        />
      ))}
    </div>
  );
}

/** Every song tagged with one genre. The route key is the genre name as the library lists it. */
export function GenreView({ keyName }: { keyName: string }) {
  const { data: tracks } = useLibraryQuery(async () => (await invoke('library:query', { kind: 'audio', genre: keyName, sort: 'name' })).items, [keyName]);
  if (!tracks) return <div className="page-loading"><Spinner size={22} /></div>;
  if (tracks.length === 0) return <EmptyState icon={Tags} title="Genre not found" message="No songs with this genre are in your library." />;

  // One cover per album, so the poster is a mosaic of what the genre actually contains.
  const covers: number[] = [];
  const seenAlbums = new Set<string>();
  for (const t of tracks) {
    const album = `${t.albumArtist ?? t.artist ?? ''}\u0000${t.album ?? ''}`;
    if (!t.hasArt || seenAlbums.has(album)) continue;
    seenAlbums.add(album);
    covers.push(t.id);
  }
  const total = tracks.reduce((a, t) => a + t.durationSec, 0);
  const artists = new Set(tracks.map((t) => t.albumArtist ?? t.artist ?? '')).size;
  const play = (shuffle: boolean) => useMusic.getState().playItems(tracks, 0, { shuffle });

  return (
    <>
      <PageHeader title={keyName} />
      <DetailHeader
        artMediaId={covers[0] ?? null}
        poster={covers.length ? <div className="folder-art"><Mosaic ids={covers.slice(0, 4)} title={keyName} kind="audio" /></div> : <GenreTile name={keyName} />}
      >
        <div className="t-caps">Genre</div>
        <h1 className="t-large-title detail__title">{keyName}</h1>
        <div className="detail__meta secondary">
          <span>{plural(tracks.length, 'song')}</span>
          <span>{plural(artists, 'artist')}</span>
          <span>{formatDuration(total, { long: true })}</span>
        </div>
        <div className="detail__actions">
          <Button variant="primary" size="lg" icon={Play} onClick={() => play(false)}>Play</Button>
          <Button size="lg" icon={Shuffle} onClick={() => play(true)}>Shuffle</Button>
        </div>
      </DetailHeader>
      <div className="detail-body detail-body--flush">
        <TrackTable items={tracks} showArtwork showAlbum />
      </div>
    </>
  );
}

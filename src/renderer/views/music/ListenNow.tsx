import { Music2, Shuffle } from 'lucide-react';
import { useMemo } from 'react';
import { buildMixes, smartShuffle, type Mix } from '@shared/music-mix';
import { invoke } from '../../api';
import { Mosaic } from '../../components/Artwork';
import { AlbumCard, CardShell, MediaCard } from '../../components/cards';
import { Shelf } from '../../components/layout';
import { Button, EmptyState, Spinner } from '../../components/ui';
import { useLibraryQuery } from '../../lib/hooks';
import { useLibrary } from '../../state/library';
import { useMusic } from '../../state/music';
import { navigate } from '../../state/router';
import { plural } from './format';

function MixCard({ mix }: { mix: Mix }) {
  const play = () => useMusic.getState().playItems(mix.items, 0, { shuffle: false });
  return (
    <CardShell
      title={mix.title} subtitle={mix.subtitle} width={196}
      art={<Mosaic ids={mix.artIds} title={mix.title} kind="audio" />}
      onOpen={play} onPlay={play}
    />
  );
}

/** The front page of the Music section: start listening straight away, or browse what is new and recent. */
export function ListenNowTab() {
  // Every song, for Shuffle All and the mixes. Re-read when a scan settles and on changes while idle, not on every
  // tick of a scan: that would download the whole library several times a second.
  const settled = useLibrary((s) => (s.scan ? -1 : s.revision));
  const { data: library } = useLibraryQuery(async () => (await invoke('library:query', { kind: 'audio', sort: 'title' })).items, [settled], { live: false });
  const { data: recent } = useLibraryQuery(() => invoke('history:recent', ['audio'], 20), []);
  const { data: albums } = useLibraryQuery(() => invoke('library:albums', { sort: 'added', desc: true, limit: 20 }), []);
  // Built once per library snapshot (the builder shuffles), so the mixes do not reshuffle on re-renders or playback ticks.
  const mixes = useMemo(() => (library ? buildMixes(library) : []), [library]);

  if (!library) return <div className="page-loading"><Spinner size={22} /></div>;
  if (library.length === 0) {
    return <EmptyState icon={Music2} title="No music yet" message="Songs from your library folders show up here, ready to shuffle, mix and play." />;
  }

  const recentSongs = recent ?? [];
  const recentAlbums = albums?.items ?? [];
  const shuffleAll = () => useMusic.getState().playItems(smartShuffle(library), 0, { shuffle: false });

  return (
    <>
      <div className="listen-hero">
        <p className="secondary t-subhead listen-hero__text">
          {plural(library.length, 'song')}{albums ? ` · ${plural(albums.total, 'album')}` : ''}
        </p>
        <Button variant="primary" size="lg" icon={Shuffle} onClick={shuffleAll}>Shuffle All</Button>
      </div>

      {mixes.length > 0 && (
        <Shelf title="Made for You" subtitle="Mixes built from your library">
          {mixes.map((mix) => <MixCard key={mix.id} mix={mix} />)}
        </Shelf>
      )}
      {recentSongs.length > 0 && (
        <Shelf title="Recently Played">
          {recentSongs.map((m) => <MediaCard key={m.id} item={m} queue={recentSongs} shape="square" width={164} />)}
        </Shelf>
      )}
      {recentAlbums.length > 0 && (
        <Shelf title="Recently Added" onSeeAll={() => navigate({ name: 'music', tab: 'albums' })}>
          {recentAlbums.map((a) => <AlbumCard key={a.key} album={a} width={164} />)}
        </Shelf>
      )}
    </>
  );
}

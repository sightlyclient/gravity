import { Dices, FolderPlus, Sparkles } from 'lucide-react';
import { greetingFor } from '@shared/fun';
import { comboLabel, effectiveKeymap } from '@shared/hotkeys';
import { invoke, isMac } from '../api';
import { AlbumCard, MediaCard } from '../components/cards';
import { Hero } from '../components/Hero';
import { artShape, shelfWidth } from '../lib/art';
import { useSurprise } from '../components/SurpriseMe';
import { UpNextCard, WatchlistCard } from '../components/WatchCards';
import { PageHeader, Shelf } from '../components/layout';
import { Button, EmptyState, Spinner } from '../components/ui';
import { useLibraryQuery } from '../lib/hooks';
import { navigate } from '../state/router';
import { useLibrary } from '../state/library';
import { useSettings } from '../state/settings';
import { toast } from '../state/ui';

export async function addFolderFlow(): Promise<void> {
  try {
    const root = await invoke('roots:add', null);
    if (root) toast('success', `Added “${root.name}” — scanning now`);
  } catch (err) {
    toast('error', (err as Error).message);
  }
}

export function HomeView() {
  const roots = useLibrary((s) => s.roots);
  const rootsLoaded = useLibrary((s) => s.rootsLoaded);
  const scan = useLibrary((s) => s.scan);
  const shelves = useSettings((s) => s.settings.home.shelves);
  const { data, loading } = useLibraryQuery(() => invoke('library:home'), []);
  const upNextOn = shelves.some((s) => s.id === 'upNext' && s.enabled);
  const watchOn = shelves.some((s) => s.id === 'watchlist' && s.enabled);
  const { data: watch, loading: watchLoading } = useLibraryQuery(() => invoke('watch:overview'), []);
  const homeHero = useSettings((s) => s.settings.appearance.homeHero);
  const greetingOn = useSettings((s) => s.settings.appearance.greeting);
  const surpriseKey = useSettings((s) => effectiveKeymap(s.settings.hotkeys)['app.surprise']?.[0]);

  if (rootsLoaded && roots.length === 0) {
    return (
      <>
        <PageHeader title="Home" />
        <div className="welcome">
          <div className="welcome__orb" aria-hidden="true" />
          <EmptyState icon={Sparkles} title="Welcome to Gravity" message="Add the folders that hold your movies, shows, music, comics and books. Gravity reads them in place, keeps itself up to date, and never uploads anything.">
            <Button variant="primary" size="lg" icon={FolderPlus} onClick={() => void addFolderFlow()}>Add Library Folder…</Button>
            <p className="t-footnote tertiary">You can also drop a folder anywhere on this window.</p>
          </EmptyState>
        </div>
      </>
    );
  }

  const total = data ? Object.values(data.counts).reduce((a, b) => a + b, 0) : 0;
  if (data && total === 0) {
    return (
      <>
        <PageHeader title="Home" />
        <EmptyState icon={scan ? Sparkles : FolderPlus} title={scan ? 'Reading your library…' : 'Nothing here yet'} message={scan ? `${scan.scanned.toLocaleString()} files looked at so far. Items appear as they are found.` : 'Your folders don’t contain any media Gravity recognises yet. Add another folder or check that the drive is connected.'}>
          {scan ? <Spinner size={22} /> : <Button icon={FolderPlus} onClick={() => void addFolderFlow()}>Add Library Folder…</Button>}
        </EmptyState>
      </>
    );
  }
  if (!data || ((upNextOn || watchOn) && !watch && watchLoading)) return <><PageHeader title="Home" /><div className="page-loading"><Spinner size={22} /></div></>;

  const heroCandidates = [...data.continueWatching, ...data.recentVideos].filter((m) => m.hasArt);
  const hero = heroCandidates[0];
  const heroQueue = hero && data.continueWatching.includes(hero) ? data.continueWatching : data.recentVideos;

  // With an Up Next shelf, Continue Watching keeps to things that are actually under way: the "next episode"
  // fillers it used to carry (episodes nobody has started) now live in Up Next, where they can be hidden.
  const continueWatching = upNextOn && watch ? data.continueWatching.filter((m) => !(m.vclass === 'episode' && !m.completed && m.positionSec <= 10)) : data.continueWatching;
  const watchlistShelf = (watch?.watchlist ?? []).filter((e) => e.available && !e.watched);

  const render: Record<string, React.ReactNode> = {
    continueWatching: continueWatching.length ? (
      <Shelf key="cw" title="Continue Watching">
        {continueWatching.map((m) => <MediaCard key={m.id} item={m} queue={continueWatching} shape="wide" width={296} playOnClick showResume />)}
      </Shelf>
    ) : null,
    upNext: watch?.upNext.length ? (
      <Shelf key="un" title="Up Next" onSeeAll={() => navigate({ name: 'watchlist' })}>
        {watch.upNext.map((e) => <UpNextCard key={e.seriesKey} entry={e} />)}
      </Shelf>
    ) : null,
    watchlist: watchlistShelf.length ? (
      <Shelf key="wl" title="Watchlist" onSeeAll={() => navigate({ name: 'watchlist' })}>
        {watchlistShelf.map((e) => <WatchlistCard key={e.id} entry={e} />)}
      </Shelf>
    ) : null,
    continueReading: data.continueReading.length ? (
      <Shelf key="cr" title="Continue Reading">
        {data.continueReading.map((m) => <MediaCard key={m.id} item={m} queue={data.continueReading} shape="tall" width={150} />)}
      </Shelf>
    ) : null,
    recentVideos: data.recentVideos.length ? (
      <Shelf key="rv" title="Recently Added" onSeeAll={() => navigate({ name: 'videos' })}>
        {data.recentVideos.map((m) => <MediaCard key={m.id} item={m} queue={data.recentVideos} width={shelfWidth(artShape(m))} />)}
      </Shelf>
    ) : null,
    recentAlbums: data.recentAlbums.length ? (
      <Shelf key="ra" title="New Albums" onSeeAll={() => navigate({ name: 'music', tab: 'albums' })}>
        {data.recentAlbums.map((a) => <AlbumCard key={a.key} album={a} width={164} />)}
      </Shelf>
    ) : null,
    recentlyPlayedMusic: data.recentlyPlayedMusic.length ? (
      <Shelf key="rp" title="Recently Played">
        {data.recentlyPlayedMusic.map((m) => <MediaCard key={m.id} item={m} queue={data.recentlyPlayedMusic} shape="square" width={164} />)}
      </Shelf>
    ) : null,
    recentComics: data.recentComics.length ? (
      <Shelf key="rc" title="Manga, Comics & Books" onSeeAll={() => navigate({ name: 'comics' })}>
        {data.recentComics.map((m) => <MediaCard key={m.id} item={m} queue={data.recentComics} shape="tall" width={150} />)}
      </Shelf>
    ) : null,
    favorites: data.favorites.length ? (
      <Shelf key="fv" title="Favourites" onSeeAll={() => navigate({ name: 'favorites' })}>
        {data.favorites.map((m) => <MediaCard key={m.id} item={m} queue={data.favorites} width={shelfWidth(artShape(m))} />)}
      </Shelf>
    ) : null
  };

  // Without the hero the greeting takes the page title and the Surprise button sits in the header; with it, both go in a row under the banner.
  const greeting = greetingFor(new Date().getHours());
  const surprise = (
    <Button icon={Dices} title={surpriseKey ? `Surprise Me (${comboLabel(surpriseKey, isMac)})` : 'Surprise Me'} onClick={() => useSurprise.getState().show()}>Surprise Me</Button>
  );

  return (
    <div className={`home ${loading ? 'is-refreshing' : ''}`}>
      {hero && homeHero ? (
        <>
          <Hero item={hero} queue={heroQueue} />
          <div className="home__bar">
            {greetingOn && <h2 className="t-title-2">{greeting}</h2>}
            {surprise}
          </div>
        </>
      ) : (
        <PageHeader title={greetingOn ? greeting : 'Home'}>{surprise}</PageHeader>
      )}
      <div className="home__shelves">
        {shelves.filter((s) => s.enabled).map((s) => render[s.id])}
      </div>
    </div>
  );
}

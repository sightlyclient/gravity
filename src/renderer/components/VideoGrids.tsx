import type { MediaItem, SeriesSummary } from '@shared/types';
import { artShape } from '../lib/art';
import { useSettings } from '../state/settings';
import { MediaCard, SeriesCard } from './cards';
import { VirtualGrid } from './VirtualGrid';

/**
 * Videos grouped by artwork shape, so every card in a grid has the same proportions and nothing is letterboxed:
 * shows and clips are wide, movies are tall. Each group keeps the order it was given.
 */
export function VideoGrids({ series, items }: { series: SeriesSummary[]; items: MediaItem[] }) {
  const poster = useSettings((s) => s.settings.appearance.posterSize);
  const movies = items.filter((m) => artShape(m) === 'tall');
  const others = items.filter((m) => artShape(m) !== 'tall');
  const groups = [series.length, movies.length, others.length].filter(Boolean).length;
  const heading = (text: string) => (groups > 1 ? <h2 className="t-title-2 section-title video-group">{text}</h2> : null);
  const wide = { minWidth: Math.max(200, Math.round(poster * 1.35)), aspect: 9 / 16, labelHeight: 50 };
  return (
    <>
      {series.length > 0 && (
        <>
          {heading('TV Shows')}
          <VirtualGrid items={series} getKey={(s) => `${s.key}#${s.season}`} {...wide} renderItem={(s) => <SeriesCard series={s} />} />
        </>
      )}
      {movies.length > 0 && (
        <>
          {heading('Movies')}
          <VirtualGrid items={movies} getKey={(m) => m.id} minWidth={Math.max(120, poster - 24)} aspect={1.5} labelHeight={50} renderItem={(m) => <MediaCard item={m} queue={items} shape="tall" />} />
        </>
      )}
      {others.length > 0 && (
        <>
          {heading(others.every((m) => m.vclass === 'episode') ? 'Episodes' : 'Other Videos')}
          <VirtualGrid items={others} getKey={(m) => m.id} {...wide} renderItem={(m) => <MediaCard item={m} queue={items} shape="wide" />} />
        </>
      )}
    </>
  );
}

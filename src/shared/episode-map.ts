/**
 * Releases and TMDB do not always number a long show the same way. A file's season/episode is found directly when
 * TMDB has it; otherwise it is read as the n-th episode of that season (TMDB numbering straight through), or as an
 * absolute number counted across all seasons (anime releases such as "Show - 200").
 */
export interface NumberedEpisode { season: number; episode: number }

export function locateEpisode<T extends NumberedEpisode>(
  local: NumberedEpisode, seasons: ReadonlyMap<number, readonly T[]>, counts: readonly { season: number; count: number }[]
): { season: number; index: number; direct: T | null } | null {
  const own = seasons.get(local.season);
  const direct = own?.find((e) => e.episode === local.episode);
  if (direct) return { season: local.season, index: -1, direct };
  if (local.season === 0) return null;
  // Season numbered straight through by TMDB (season 2 starts at 27), file numbered from 1.
  if (own?.length && local.episode <= own.length && local.episode < Math.min(...own.map((e) => e.episode))) {
    return { season: local.season, index: local.episode - 1, direct: null };
  }
  // Absolute numbers come from files with no season of their own (read as season 1), or are past every earlier season.
  const earlier = counts.filter((c) => c.season < local.season).reduce((n, c) => n + c.count, 0);
  if (local.season > 1 && (!own || local.episode <= earlier)) return null;
  let before = 0;
  for (const c of counts) {
    if (local.episode <= before + c.count) return { season: c.season, index: local.episode - before - 1, direct: null };
    before += c.count;
  }
  return null;
}

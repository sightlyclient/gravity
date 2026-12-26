import type { VideoClass } from './types';

/**
 * Filename / folder heuristics used when a file has no usable tags or .nfo.
 * Pure functions so they can be unit-tested without a file system.
 */

// Words that release names use but that are ordinary words in a title too ("The Web", "Limited Time").
const SOFT_TOKENS = ['web', 'proper', 'repack', 'extended', 'unrated', 'remastered', 'imax', 'multi', 'dual', 'subbed', 'dubbed', 'internal', 'limited', 'vision'];
const TECH_TOKENS = [
  '2160p', '1080p', '1080i', '720p', '576p', '480p', '4k', 'uhd', 'bluray', 'blu-ray', 'bdrip',
  'brrip', 'bdremux', 'remux', 'webrip', 'web-dl', 'webdl', 'hdtv', 'pdtv', 'dvdrip',
  'dvdscr', 'hdrip', 'x264', 'x265', 'h264', 'h265', 'h.264', 'h.265', 'hevc', 'avc', 'av1', 'xvid',
  'divx', 'aac', 'ac3', 'eac3', 'dts', 'dts-hd', 'truehd', 'atmos', 'ddp5', 'dd5', 'flac', 'hdr',
  'hdr10', 'hdr10plus', 'dv', 'dolby', '10bit', '8bit', 'amzn', 'nf', 'dsnp', 'hmax', 'atvp'
];
const tokenRe = (tokens: string[]) => new RegExp(`(?:^|[\\s._\\-\\[(])(?:${tokens.map(escapeRe).join('|')})(?=$|[\\s._\\-\\])])`, 'i');
const TECH_RE = tokenRe([...TECH_TOKENS, ...SOFT_TOKENS]);
/** For names a person (or Clean Up) wrote as "Show - S01E02 - Title": only unmistakable tags end them. */
const HARD_TECH_RE = tokenRe(TECH_TOKENS);

// ---------------------------------------------------------------------------
// Uploader watermarks ("-DBD-Raws", "Judus Raws"), which are never part of a name

/** "DBD-Raws", "Erai-raws", "Judas Raws" anywhere after a dash, with whatever the uploader added behind it. */
const RAWS_AFTER_DASH = /[\s._]*[-–—]\s*[a-z0-9]{2,}[-_. ]?raws(?![a-z0-9]).*$/i;
/** The same at the end without a dash: "Title Judus Raws". "In the Raws" is a title. */
const RAWS_AT_END = /[\s._]+(?!(?:the|a|an|in|of|and|to)[-_. ])[a-z0-9]{2,}[-_. ]raws(?:\s*\([^()]*\))?\s*$/i;
const RAWS_AT_START = /^\s*(?!the[-_. ])[a-z0-9]{2,}-raws\s*[-–—]\s*/i;
/** Groups without "Raws": only glued to their dash ("Title -Judas"), so a title such as "Title - Judas" survives. */
const GROUP_SUFFIX = /[-–](?:Judas|Judus|SubsPlease|HorribleSubs|EMBER|AnimeTime|ASW)\s*$/;

export function stripWatermark(name: string): string {
  const out = name.replace(RAWS_AT_START, '').replace(RAWS_AFTER_DASH, '').replace(RAWS_AT_END, '').replace(GROUP_SUFFIX, '').replace(/[\s\-–—._]+$/, '');
  return out.trim() ? out : name;
}

/** "[DBD-Raws][Bleach][001][1080P]": every part is bracketed, so the name has to be read out of the brackets. */
function unbracket(name: string): string {
  const m = /^\s*\[[^\]]*(?:raws|subs)[^\]]*\]\s*\[([^\]]+)\]\s*\[(\d{1,4})(?:v\d)?\]/i.exec(name);
  return m ? `[raw] ${m[1]} - ${m[2]}` : name;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface ParsedVideoName {
  title: string;
  year: number | null;
  series: string | null;
  season: number | null;
  episode: number | null;
  episodeEnd: number | null;
  episodeTitle: string | null;
  isEpisode: boolean;
}

/** Replace dot/underscore separators by spaces when the name uses them as word breaks. */
export function dePunctuate(s: string): string {
  let out = s.trim();
  const spaces = (out.match(/ /g) ?? []).length;
  const seps = (out.match(/[._]/g) ?? []).length;
  if (seps > spaces) out = out.replace(/[._]+/g, ' ');
  return out.replace(/\s+/g, ' ').trim();
}

function stripBrackets(s: string): string {
  // "(BD)" says where the rip came from; it is not part of the name.
  return s.replace(/\[[^\]]*\]/g, ' ').replace(/\{[^}]*\}/g, ' ').replace(/\((?:BD|BDMV)\)/gi, ' ');
}

function cutAtTechToken(s: string, re: RegExp = TECH_RE): string {
  const m = re.exec(s);
  if (!m) return s;
  // "Show (BD 1080p)" is cut inside the bracket: drop what is left of it, keeping a release year.
  return s.slice(0, m.index).replace(/[([]([^()[\]]*)$/, (_, inside: string) => {
    const year = /\b(?:19[2-9]\d|20[0-4]\d)\b/.exec(inside);
    return year ? `(${year[0]})` : '';
  });
}

function cleanTitle(s: string): string {
  return dePunctuate(s)
    .replace(/\(\s*\)/g, '')
    .replace(/^[\s\-–—:,.]+|[\s\-–—:,.(]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Find a plausible release year in `s`, preferring parenthesised years. Returns [year, indexOfMatch]. */
export function findYear(s: string): [number, number] | null {
  const paren = /[([](19[2-9]\d|20[0-4]\d)[)\]]/g;
  let m: RegExpExecArray | null;
  let last: [number, number] | null = null;
  while ((m = paren.exec(s))) last = [Number(m[1]), m.index];
  if (last) return last;
  // Bare year: only accept when it is delimited and not the whole title.
  const bare = /(?:^|[\s._-])(19[2-9]\d|20[0-4]\d)(?=$|[\s._-])/g;
  while ((m = bare.exec(s))) {
    const idx = m.index + (m[0].length - m[1].length);
    if (idx > 0) last = [Number(m[1]), idx];
  }
  return last;
}

const SXXEXX = /(?:^|[^a-z0-9])s(\d{1,2})[ ._-]?e(\d{1,3})(?:[ ._-]?(?:-|e|-e)[ ._-]?(\d{1,3}))?(?![a-z0-9]*\d{3})/i;
const NXNN = /(?:^|[^a-z0-9])(\d{1,2})x(\d{2,3})(?![0-9]|p\b)/i;
const SEASON_DIR = /^(?:season|series|staffel|saison|temporada|s)[ ._-]*(\d{1,2})(?:\b|$)/i;
const SPECIALS_DIR = /^(?:specials?|extras?)$/i;
const EP_WORD = /(?:^|[^a-z0-9])(?:episode|ep|e|sp|ova|oad)[ ._-]?(\d{1,3})(?![0-9])/i;
const ANIME = /^\s*(?:\[[^\]]+\]\s*)?(.+?)\s+-\s+(\d{1,3})(?:v\d)?(?:\s|\.|\[|\(|$)/;
const LEADING_NUM = /^\s*(\d{1,3})\s*(?:[-.)_]|\s)\s*(.*)$/;
/** "Show Season 1 Episode 2", "Show.Season.1.Episode.2", "Series 2 Episode 4" (inside a show folder). */
const SEASON_EP = /(?:^|[^a-z0-9])(?:season|series)[ ._-]*(\d{1,2})[ ._-]*(?:episode|ep)[ ._-]*(\d{1,3})(?![0-9])/i;
/** "Show - 1x2": a one-digit episode only counts after " - ", so "Movie 4x4" stays a movie. */
const DASH_NX = /\s-\s*(\d{1,2})x(\d{1,3})(?![0-9]|p\b)/i;
/** "Show - Episode 05": the " - " makes it an episode whatever follows. */
const DASH_EP = /\s-\s*(?:episode|ep)[ ._-]*(\d{1,3})(?![0-9])/i;
/** "Show Ep 5 [720p]": a bare episode word counts only when nothing but tech tags follow it. */
const LOOSE_EP = /(?:^|[^a-z0-9])(?:episode|ep)[ ._-]*(\d{1,3})(?![0-9])/i;
/** Download-site prefixes such as "www.example.com - Show - S01E02". */
const SITE_PREFIX = /^\s*(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|info|tv|to|me|io|cc|ws|xyz|ru|co|eu|biz|site|online)\s+-\s+/i;

/** "Show S3", "Show Season 3", "Show 3rd Season" → the number, so every season of a show shares one name. */
const TRAIL_SEASON = /[\s._-]+(?:s(?:eason)?[\s._-]*(\d{1,2})|(\d{1,2})(?:st|nd|rd|th)[\s._-]+season)$/i;
const TRAIL_SPECIAL = /[\s._-]+(?:extras?|specials?)$/i;
/** Batch folders such as "Bleach - 001 ~ 366". */
const BATCH_RANGE = /\s+-?\s*\d{1,4}\s*[~–-]\s*\d{1,4}\b.*$/;

function splitSeason(s: string): { name: string; season: number | null } {
  const m = TRAIL_SEASON.exec(s);
  return m ? { name: cleanTitle(s.slice(0, m.index)), season: Number(m[1] ?? m[2]) } : { name: s, season: null };
}

/** What the folders above a file say about its show: "Black Clover S01 1080p BluRay x265", "Season 2", "Extras"… */
interface DirHint { show: string | null; season: number | null; special: boolean; tv: boolean }

function dirHint(dirs: string[]): DirHint {
  let season: number | null = null;
  let special = false;
  let suffixed = false;
  for (const d of dirs) {
    const t = d.trim();
    if (SPECIALS_DIR.test(t)) { special = true; continue; }
    const sm = SEASON_DIR.exec(t);
    if (sm) { season ??= Number(sm[1]); continue; }
    // "The Web Season 1" is a folder somebody named, not a release name.
    const tidy = /\s(?:season\s\d{1,2}|specials)$/i.test(t);
    let name = cleanTitle(cutAtTechToken(stripBrackets(t), tidy ? HARD_TECH_RE : TECH_RE).replace(BATCH_RANGE, ''));
    const sp = TRAIL_SPECIAL.exec(name);
    if (sp) { special = true; suffixed = true; name = cleanTitle(name.slice(0, sp.index)); }
    const ss = splitSeason(name);
    if (!ss.name) continue;
    season ??= ss.season;
    return { show: ss.name, season, special, tv: season != null || suffixed };
  }
  return { show: null, season, special, tv: season != null };
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** One name begins with the other ("JoJo" / "JoJo's Bizarre Adventure"): the same show spelled shorter. */
function related(a: string, b: string): boolean {
  const x = norm(a), y = norm(b);
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 4 && long.startsWith(short);
}

/**
 * "Show - Episode 05" or "Show Ep 5 [720p]" with no season marker. Release years and "Episode 4 A New Hope"
 * (words after the number, no " - ") stay movies.
 */
function looseEpisode(noBrackets: string): { episode: number; seriesPart: string; tail: string } | null {
  if (findYear(noBrackets)) return null;
  const d = DASH_EP.exec(noBrackets);
  if (d) return { episode: Number(d[1]), seriesPart: noBrackets.slice(0, d.index), tail: noBrackets.slice(d.index + d[0].length) };
  const e = LOOSE_EP.exec(noBrackets);
  if (!e) return null;
  const tail = noBrackets.slice(e.index + e[0].length);
  return cleanTitle(cutAtTechToken(tail)) ? null : { episode: Number(e[1]), seriesPart: noBrackets.slice(0, e.index), tail };
}

/**
 * Parse a video file name (without extension) in the context of its parent folders.
 * `dirs` is ordered nearest-first: [parent, grandparent, ...].
 */
export function parseVideoName(baseName: string, dirs: string[] = []): ParsedVideoName {
  const raw = stripWatermark(unbracket(baseName.replace(SITE_PREFIX, '')));
  const noBrackets = stripBrackets(raw);
  const hint = dirHint(dirs);

  let season: number | null = null;
  let episode: number | null = null;
  let episodeEnd: number | null = null;
  let seriesPart: string | null = null;
  let tail = '';
  let explicit = false;

  const m = SXXEXX.exec(noBrackets) ?? NXNN.exec(noBrackets) ?? SEASON_EP.exec(noBrackets) ?? DASH_NX.exec(noBrackets);
  const loose = m ? null : looseEpisode(noBrackets);
  if (m) {
    season = Number(m[1]);
    explicit = true;
    episode = Number(m[2]);
    episodeEnd = m[3] ? Number(m[3]) : null;
    seriesPart = noBrackets.slice(0, m.index);
    tail = noBrackets.slice(m.index + m[0].length);
  } else if (loose && (cleanTitle(loose.seriesPart) || hint.show)) {
    episode = loose.episode;
    seriesPart = loose.seriesPart;
    tail = loose.tail;
  } else if (hint.season != null || hint.special) {
    // A season / specials folder or a "Show S01 …" folder: the file only needs a loose number.
    const em = EP_WORD.exec(noBrackets);
    const lm = LEADING_NUM.exec(cutAtTechToken(noBrackets));
    const am = ANIME.exec(raw);
    if (em) {
      episode = Number(em[1]);
      tail = noBrackets.slice(em.index + em[0].length);
      seriesPart = noBrackets.slice(0, em.index);
    } else if (lm) {
      episode = Number(lm[1]);
      tail = lm[2] ?? '';
      seriesPart = '';
    } else if (am) {
      episode = Number(am[2]);
      seriesPart = am[1] ?? '';
    } else if (hint.special && hint.tv) {
      // An extra with no number ("NCOP", "Creditless Ending"): a season-0 entry named after the file.
      seriesPart = '';
      tail = cutAtTechToken(noBrackets);
    }
  } else {
    const am = ANIME.exec(raw);
    if (am && (/^\s*\[/.test(raw) || /\[\d{3,4}p|\[[A-F0-9]{8}\]/i.test(raw))) {
      episode = Number(am[2]);
      seriesPart = am[1] ?? '';
    }
  }

  if (episode != null || seriesPart != null) {
    const seriesRe = explicit && /\s-\s*$/.test(seriesPart ?? '') ? HARD_TECH_RE : TECH_RE;
    const tailRe = /^\s+-\s/.test(tail) ? HARD_TECH_RE : TECH_RE;
    let series = seriesPart != null ? cleanTitle(cutAtTechToken(seriesPart, seriesRe)) : '';
    const split = splitSeason(series);
    series = split.name;
    // Folder names are usually the tidier spelling ("JoJo" in the file, "JoJo's Bizarre Adventure" on disk).
    if (hint.show && (!series || (related(series, hint.show) && norm(hint.show).length >= norm(series).length))) series = hint.show;
    if (!series) series = cleanTitle(dirs.find((d) => !SEASON_DIR.test(d.trim()) && !SPECIALS_DIR.test(d.trim())) ?? '');
    const yearInSeries = findYear(series);
    let year: number | null = null;
    if (yearInSeries) {
      year = yearInSeries[0];
      series = cleanTitle(series.slice(0, yearInSeries[1]));
    }
    if (!explicit) season = hint.special ? 0 : (split.season ?? hint.season ?? 1);
    let epTitle = cleanTitle(cutAtTechToken(tail, tailRe).replace(/^[\s\-–—._]+/, '')) || null;
    // "Black Clover - NCOP 1": drop the show name so the title reads "NCOP 1".
    if (epTitle && series && epTitle.toLowerCase().startsWith(series.toLowerCase())) epTitle = cleanTitle(epTitle.slice(series.length)) || null;
    return {
      title: epTitle ?? (episode != null ? `Episode ${episode}` : cleanTitle(noBrackets) || raw),
      year,
      series: series || null,
      season,
      episode,
      episodeEnd,
      episodeTitle: epTitle,
      isEpisode: true
    };
  }

  // Movie / generic video.
  const base = cutAtTechToken(noBrackets);
  const y = findYear(base) ?? findYear(noBrackets);
  let titlePart = base;
  let year: number | null = null;
  if (y) {
    year = y[0];
    const before = noBrackets.slice(0, y[1]);
    if (cleanTitle(cutAtTechToken(before))) titlePart = cutAtTechToken(before);
  }
  let title = cleanTitle(titlePart);
  if (!title) title = cleanTitle(noBrackets) || cleanTitle(raw) || raw;
  if (year == null) {
    // "Movies/Title (2019)/title.mkv" — the folder often carries the year.
    const dirYear = dirs[0] ? findYear(dirs[0]) : null;
    if (dirYear) year = dirYear[0];
  }
  return { title, year, series: null, season: null, episode: null, episodeEnd: null, episodeTitle: null, isEpisode: false };
}

/** Movies need a year or feature length; short year-less files are treated as clips. */
export function classifyVideo(parsed: ParsedVideoName, durationSec: number): VideoClass {
  if (parsed.isEpisode) return 'episode';
  if (parsed.year != null) return 'movie';
  if (durationSec >= 40 * 60) return 'movie';
  return 'clip';
}

// ---------------------------------------------------------------------------
// Music

export interface ParsedTrackName {
  trackNo: number | null;
  discNo: number | null;
  artist: string | null;
  title: string;
}

/** "01 - Title", "1-05 Title", "Artist - Title", "03. Title" */
export function parseTrackName(baseName: string): ParsedTrackName {
  let s = dePunctuate(baseName);
  let trackNo: number | null = null;
  let discNo: number | null = null;
  const disc = /^(\d{1,2})[-.](\d{1,3})\s*[-.)]?\s+(.+)$/.exec(s);
  if (disc) {
    discNo = Number(disc[1]);
    trackNo = Number(disc[2]);
    s = disc[3]!;
  } else {
    const lead = /^(\d{1,3})\s*(?:[-.)]|\s)\s*(.+)$/.exec(s);
    if (lead && lead[2] && !/^\d+$/.test(lead[2])) {
      trackNo = Number(lead[1]);
      s = lead[2];
    }
  }
  let artist: string | null = null;
  const parts = s.split(/\s+-\s+/);
  if (parts.length === 2 && parts[0]!.length <= 60) {
    artist = parts[0]!.trim();
    s = parts[1]!.trim();
  }
  return { trackNo, discNo, artist, title: s || baseName };
}

// ---------------------------------------------------------------------------
// Comics / manga

export interface ParsedComicName {
  series: string;
  volume: number | null;
  chapter: number | null;
  title: string;
}

const VOL_RE = /(?:^|[\s._\-([])(?:vol(?:ume)?\.?|v)[\s._-]*(\d{1,3}(?:\.\d)?)(?![0-9a-z])/i;
const CH_RE = /(?:^|[\s._\-([])(?:ch(?:apter)?\.?|c)[\s._-]*(\d{1,4}(?:\.\d)?)(?![0-9a-z])/i;
const TRAILING_NUM = /^(.*?)[\s._-]+(\d{1,4})$/;

export function parseComicName(baseName: string, parentDir: string | null): ParsedComicName {
  const noBr = stripBrackets(baseName).replace(/\([^)]*\)/g, ' ');
  const vm = VOL_RE.exec(noBr);
  const cm = CH_RE.exec(noBr);
  let seriesPart = noBr;
  const cut = Math.min(vm ? vm.index : Infinity, cm ? cm.index : Infinity);
  if (Number.isFinite(cut)) seriesPart = noBr.slice(0, cut);
  let series = cleanTitle(seriesPart);
  let volume = vm ? Number(vm[1]) : null;
  let chapter = cm ? Number(cm[1]) : null;
  if (volume == null && chapter == null) {
    const t = TRAILING_NUM.exec(cleanTitle(noBr));
    if (t) {
      series = cleanTitle(t[1]!);
      volume = Number(t[2]);
    }
  }
  if (!series && parentDir) series = cleanTitle(parentDir);
  const title = cleanTitle(noBr) || baseName;
  return { series: series || cleanTitle(parentDir ?? '') || title, volume, chapter, title };
}

/** Does this list of file names look like numbered comic pages? */
export function looksLikeComicPages(names: string[]): boolean {
  if (names.length < 5) return false;
  const numbered = names.filter((n) => /(^|[^0-9])\d{1,4}(?=[^0-9]*$)/.test(n.replace(/\.[^.]+$/, '')));
  return numbered.length / names.length >= 0.8;
}

// ---------------------------------------------------------------------------
// Sidecar artwork

const POSTER_NAMES = ['poster', 'folder', 'cover', 'front', 'thumb', 'albumart', 'albumartsmall', 'movie', 'show'];

/**
 * Pick the best artwork file for a media file from the names present in its folder.
 * `siblings` are file names (not paths) in the same directory.
 */
export function pickSidecarArt(mediaBase: string, siblings: string[], isImageExt: (ext: string) => boolean): string | null {
  const lowerBase = mediaBase.toLowerCase();
  const imgs = siblings.filter((n) => {
    const i = n.lastIndexOf('.');
    return i > 0 && isImageExt(n.slice(i + 1));
  });
  const stem = (n: string) => n.slice(0, n.lastIndexOf('.')).toLowerCase();
  // 1) <media>-poster.jpg / <media>.jpg / <media>-thumb.jpg
  const exact = imgs.find((n) => {
    const s = stem(n);
    return s === lowerBase || s === `${lowerBase}-poster` || s === `${lowerBase}-thumb` || s === `${lowerBase}-cover` || s === `${lowerBase}.poster`;
  });
  if (exact) return exact;
  // 2) folder-level poster
  for (const p of POSTER_NAMES) {
    const hit = imgs.find((n) => stem(n) === p);
    if (hit) return hit;
  }
  return null;
}

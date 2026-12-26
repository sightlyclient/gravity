import { langMatches, normalizeLang } from './playback-plan';
import type { SubtitleTrack } from './types';

/** Tags read from a subtitle file name. */
export interface SubtitleTags {
  /** Normalised 2-letter code, or '' when the name names no known language. */
  language: string;
  forced: boolean;
  sdh: boolean;
}

// Only these tokens count as languages, so words such as "web", "dl" and "the" never do.
// 'hi' is left out of the ISO 639-1 list: in subtitle names it is the hearing-impaired flag.
const ISO_639_1 = (
  'aa ab ae af ak am an ar as av ay az ba be bg bi bm bn bo br bs ca ce ch co cr cs cu cv cy ' +
  'da de dv dz ee el en eo es et eu fa ff fi fj fo fr fy ga gd gl gn gu gv ha he ho hr ht hu hy hz ' +
  'ia id ie ig ii ik io is it iu ja jv ka kg ki kj kk kl km kn ko kr ks ku kv kw ky la lb lg li ln lo lt lu lv ' +
  'mg mh mi mk ml mn mr ms mt my na nb nd ne ng nl nn no nr nv ny oc oj om or os pa pi pl ps pt ' +
  'qu rm rn ro ru rw sa sc sd se sg si sk sl sm sn so sq sr ss st su sv sw ta te tg th ti tk tl tn to tr ts tt tw ty ' +
  'ug uk ur uz ve vi vo wa wo xh yi yo za zh zu'
).split(' ');
const ISO_639_2 = [
  'eng', 'fre', 'fra', 'ger', 'deu', 'spa', 'ita', 'por', 'rus', 'jpn', 'kor', 'chi', 'zho', 'ara', 'hin', 'dut', 'nld', 'swe', 'nor',
  'dan', 'fin', 'pol', 'tur', 'cze', 'ces', 'hun', 'gre', 'ell', 'heb', 'tha', 'vie', 'ind', 'ukr', 'rum', 'ron'
];
const LANGUAGE_NAMES: Record<string, string> = {
  english: 'en', spanish: 'es', french: 'fr', german: 'de', italian: 'it', portuguese: 'pt', russian: 'ru', japanese: 'ja', korean: 'ko',
  chinese: 'zh', arabic: 'ar', hindi: 'hi', dutch: 'nl', swedish: 'sv', norwegian: 'no', danish: 'da', finnish: 'fi', polish: 'pl',
  turkish: 'tr', czech: 'cs', hungarian: 'hu', greek: 'el', hebrew: 'he', thai: 'th', vietnamese: 'vi', indonesian: 'id', ukrainian: 'uk', romanian: 'ro'
};
const LANGUAGES = new Map<string, string>([
  ...ISO_639_1.map((c): [string, string] => [c, c]),
  ...ISO_639_2.map((c): [string, string] => [c, normalizeLang(c)]),
  ...Object.entries(LANGUAGE_NAMES)
]);
const FLAG_WORDS = new Set(['forced', 'sdh', 'cc', 'hi']);
/** Words that may follow the language in a name without saying anything about it. */
const FILLER_WORDS = new Set(['default', 'full', 'signs']);

const SEPARATORS = /[._\s\-\[\]()]+/;
/** "pt-BR", "fr_CA", "es-419": one language, so it is read before the split on '-'. */
const REGIONAL = /(?<![a-z0-9])([a-z]{2,3})[-_](?:hans|hant|latn|cyrl|[a-z]{2}|\d{3})(?![a-z0-9])/g;

/** Lower-case words of a name. A regional tag collapses to its base language. */
function words(source: string): string[] {
  return source.toLowerCase().replace(REGIONAL, (tag, lang: string) => (LANGUAGES.has(lang) ? lang : tag)).split(SEPARATORS).filter(Boolean);
}

/**
 * Language and flags named in a run of words, such as ".en.forced" or " English". The last language named wins.
 * Two-letter codes are also everyday words ("no", "it", "to"), so they only count at the end of the name.
 */
export function parseSubtitleName(tokensSource: string): SubtitleTags {
  let language = '';
  let forced = false;
  let sdh = false;
  let atEnd = true;
  for (const w of words(tokensSource).reverse()) {
    if (w === 'forced') forced = true;
    else if (w === 'sdh' || w === 'cc' || w === 'hi') sdh = true;
    else if (!FILLER_WORDS.has(w) && !/^\d+$/.test(w)) {
      const code = LANGUAGES.get(w);
      if (code && !language && (atEnd || w.length > 2)) language = code;
      atEnd = false;
    }
  }
  return { language, forced, sdh };
}

export interface SidecarInput {
  /** File names, with extensions. */
  videoName: string;
  /** The other video files in the video's folder. */
  siblingVideoNames: string[];
  subtitleName: string;
  /** Name of the folder below Subs/ that holds the subtitle, else null. */
  parentFolder: string | null;
  inSubsFolder: boolean;
}

export interface SidecarMatch extends SubtitleTags {
  /** Higher is closer: 4 same stem, 3 stem prefix or Subs/<video> folder, 2 same episode, 1 loose match. */
  score: number;
}

/** Lower-case file name without its extension (the same split `extOf` uses). */
const stemOf = (name: string): string => {
  const i = name.lastIndexOf('.');
  return (i > 0 ? name.slice(0, i) : name).toLowerCase();
};

/** The text after `stem` when `name` is `stem`, or `stem` followed by '.', ' ', '_' or '-'; null otherwise. Both lower-case. */
function stemRemainder(name: string, stem: string): string | null {
  if (!stem || !name.startsWith(stem)) return null;
  const rest = name.slice(stem.length);
  return rest === '' || /^[._ -]/.test(rest) ? rest : null;
}

const SXXEYY = /(?<![a-z0-9])s(\d{1,2})[ ._-]?e(\d{1,3})(?!\d)/;
const NXMM = /(?<![a-z0-9])(\d{1,2})x(\d{2,3})(?!\d)/;
const SAMPLE = /(?<![a-z])sample(?![a-z])/;

/** Season and episode of an SxxEyy or NxMM marker in lower-case text. */
function episodeOf(text: string): [number, number] | null {
  const m = SXXEYY.exec(text) ?? NXMM.exec(text);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

const sameEpisode = (a: [number, number], b: [number, number]): boolean => a[0] === b[0] && a[1] === b[1];

/** How well a subtitle file belongs to a video, or null when it does not (including when it belongs to another video). */
export function matchSidecar(input: SidecarInput): SidecarMatch | null {
  const videoStem = stemOf(input.videoName);
  const subStem = stemOf(input.subtitleName);
  const folder = input.parentFolder === null ? null : input.parentFolder.toLowerCase();
  const video = episodeOf(videoStem);
  const subEpisode = episodeOf(subStem);
  const folderEpisode = folder === null ? null : episodeOf(folder);

  // A longer sibling video name that the subtitle starts with owns the subtitle.
  const claimed = input.siblingVideoNames.some((n) => {
    const stem = stemOf(n);
    return stem.length > videoStem.length && stemRemainder(subStem, stem) !== null;
  });
  if (claimed) return null;
  // A subtitle, or the folder it sits in, that names another episode never matches this one.
  if (video && ((subEpisode && !sameEpisode(subEpisode, video)) || (folderEpisode && !sameEpisode(folderEpisode, video)))) return null;

  if (subStem === videoStem) return { score: 4, language: '', forced: false, sdh: false };
  const rest = stemRemainder(subStem, videoStem);
  if (rest !== null) return { score: 3, ...parseSubtitleName(rest) };
  if (folder === videoStem) return { score: 3, ...parseSubtitleName(subStem) };
  if (video && (subEpisode || folderEpisode)) return { score: 2, ...parseSubtitleName(subStem) };

  // Loose matches: a lone video's Subs folder is its own, and a file named only with language or flag
  // words sits beside its video. Anything else (e.g. "Other Film.srt") is left alone.
  if (input.inSubsFolder) {
    const lone = input.siblingVideoNames.every((n) => SAMPLE.test(n.toLowerCase()));
    return lone && !folderEpisode ? { score: 1, ...parseSubtitleName(subStem) } : null;
  }
  const names = words(subStem);
  return names.length > 0 && names.every((w) => LANGUAGES.has(w) || FLAG_WORDS.has(w)) ? { score: 1, ...parseSubtitleName(subStem) } : null;
}

export interface SubtitleChoice {
  tracks: SubtitleTrack[];
  /** Language of the audio that will play, '' when unknown. */
  audioLanguage: string;
  /** Languages the viewer wants, most wanted first. */
  preferred: string[];
  mode: 'off' | 'auto' | 'always';
  /** Use subtitle files found beside the video or in its Subs folders. */
  autoLoadFiles: boolean;
  /** The last choice for this video: a track id, 'none' for no subtitles, or null. */
  remembered: string | null;
}

/** The track to turn on when a video opens, or null for none. */
export function chooseSubtitle(opts: SubtitleChoice): string | null {
  const { tracks, audioLanguage, preferred, mode, autoLoadFiles, remembered } = opts;
  if (remembered === 'none') return null;
  if (remembered && tracks.some((t) => t.id === remembered)) return remembered;
  if (mode === 'off' || tracks.length === 0) return null;

  // Earlier languages win; within one language the list order (best first) decides.
  const inLanguage = (list: SubtitleTrack[], forced: boolean): string | null => {
    for (const lang of preferred) {
      const hit = list.find((t) => !!t.isForced === forced && langMatches(t.language, lang));
      if (hit) return hit.id;
    }
    return null;
  };

  if (autoLoadFiles) {
    // A file the viewer put there is wanted whatever the audio language is, but not one in a language they did not ask for.
    const external = tracks.filter((t) => t.source === 'external' && !t.isForced);
    const hit = inLanguage(external, false) ?? external.find((t) => !t.language)?.id ?? (preferred.length === 0 ? external[0]?.id : undefined);
    if (hit) return hit;
  }

  // Image tracks are only considered when the file has no text track at all.
  const text = tracks.filter((t) => t.format !== 'bitmap');
  const pool = text.length > 0 ? text : tracks;

  if (mode === 'always') {
    return inLanguage(pool, false) ?? inLanguage(pool, true) ?? pool.find((t) => !t.isForced && !t.language)?.id ?? pool[0]?.id ?? null;
  }
  // 'auto': when the audio is already understood (or unknown), only forced subtitles, which cover foreign dialogue.
  if (!audioLanguage || preferred.some((p) => langMatches(audioLanguage, p))) {
    for (const lang of audioLanguage ? [...preferred, audioLanguage] : preferred) {
      const hit = pool.find((t) => t.isForced && langMatches(t.language, lang));
      if (hit) return hit.id;
    }
    return null;
  }
  return inLanguage(pool, false) ?? inLanguage(pool, true);
}

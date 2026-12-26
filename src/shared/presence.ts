/**
 * Discord Rich Presence: everything that can be decided without a socket or a database — settings shape,
 * text templates and the activity object Discord receives. Used by the main process and by the live
 * preview in Settings → Discord, so what the preview shows is what gets sent.
 */

/**
 * The Discord application Gravity posts as; its name in the developer portal is the name Discord shows.
 * This is a public identifier, not a secret; Settings → Discord can override it.
 */
export const DEFAULT_DISCORD_APP_ID = '1586082301580812451';

/** Discord fetches images itself, so the fallback has to be a public URL. */
export const PRESENCE_LOGO_URL = 'https://raw.githubusercontent.com/sightlyclient/gravity/main/build/icon-512.png';

export interface PresenceLines { details: string; state: string; hover: string }

export type PresenceKind = 'movie' | 'episode' | 'music';

export interface PresenceSettings {
  /** Off by default: nothing is sent to Discord until this is on. */
  enabled: boolean;
  clientId: string;
  shareVideo: boolean;
  shareMusic: boolean;
  whenPaused: 'show' | 'hide';
  timeBar: boolean;
  /** Which text follows "Watching" / "Listening to" in the member list. */
  statusLine: 'auto' | 'app' | 'details' | 'state';
  artwork: 'cover' | 'logo' | 'none';
  /** Search online for a public cover image when the library has no matched one. */
  lookupArtwork: boolean;
  /** Show the Discord toggle in the video and music players. */
  playerButton: boolean;
  templates: Record<PresenceKind, PresenceLines>;
}

export const DEFAULT_PRESENCE_TEMPLATES: Record<PresenceKind, PresenceLines> = {
  movie: { details: '{title}', state: '{year} · {genre}', hover: '{title}' },
  episode: { details: '{series}', state: 'S{season} · E{episode} · {title}', hover: '{series}' },
  music: { details: '{title}', state: '{artist}', hover: '{album}' }
};

export const DEFAULT_PRESENCE: PresenceSettings = {
  enabled: false,
  clientId: '',
  shareVideo: true,
  shareMusic: true,
  whenPaused: 'show',
  timeBar: true,
  statusLine: 'auto',
  artwork: 'cover',
  lookupArtwork: true,
  playerButton: true,
  templates: DEFAULT_PRESENCE_TEMPLATES
};

export const PRESENCE_PLACEHOLDERS = ['title', 'series', 'season', 'episode', 'year', 'genre', 'artist', 'album', 'position', 'duration', 'remaining', 'percent'] as const;
/** Placeholders that go stale while something plays, so the status has to be sent again now and then. */
export const LIVE_PLACEHOLDERS = /\{(position|remaining|percent)\}/;
export type PresenceVars = Partial<Record<(typeof PRESENCE_PLACEHOLDERS)[number], string | number | null>>;

/** What the player tells the main process. Media is named by library id only. */
export interface PresenceReport {
  mediaId: number;
  source: 'video' | 'music';
  playing: boolean;
  positionSec: number;
  durationSec: number;
  speed: number;
}

export type PresenceState = 'off' | 'needs-app-id' | 'idle' | 'connecting' | 'connected' | 'unavailable' | 'error';

export interface PresenceStatus {
  state: PresenceState;
  /** Discord user name, once connected. */
  user: string | null;
  message: string | null;
  /** The two lines currently on the profile, or null when nothing is shared. */
  sharing: { details: string; state: string } | null;
}

export interface DiscordActivity {
  /** 2 = Listening to, 3 = Watching. */
  type: 2 | 3;
  details?: string;
  state?: string;
  /** 0 = app name, 1 = state, 2 = details. */
  status_display_type: 0 | 1 | 2;
  timestamps?: { start: number; end: number };
  assets?: { large_image?: string; large_text?: string; small_image?: string; small_text?: string };
  instance: false;
}

export const appIdOf = (p: PresenceSettings): string => p.clientId.trim() || DEFAULT_DISCORD_APP_ID;
export const validAppId = (id: string): boolean => /^\d{15,25}$/.test(id);

const SEPARATOR = /(\s*[·•|]\s*|\s+[-–—]\s+)/;

/**
 * Fill `{placeholders}`. A separator-delimited part whose placeholders are all empty is left out, so a
 * film with no year never renders as "() · " and an unnumbered episode never as "S · E".
 */
export function renderTemplate(template: string, vars: PresenceVars): string {
  const value = (name: string) => String(vars[name as keyof PresenceVars] ?? '').trim();
  const known = new Set<string>(PRESENCE_PLACEHOLDERS);
  const parts = template.split(SEPARATOR);
  let out = '';
  for (let i = 0; i < parts.length; i += 2) {
    const part = parts[i]!;
    const names = [...part.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).filter((n) => known.has(n));
    if (names.length && names.every((n) => !value(n))) continue;
    const text = part.replace(/\{(\w+)\}/g, (all, n: string) => (known.has(n) ? value(n) : all))
      .replace(/\(\s*\)|\[\s*\]/g, '').replace(/\s{2,}/g, ' ').trim();
    if (!text) continue;
    out += out ? `${parts[i - 1]}${text}` : text;
  }
  return out;
}

/** Discord rejects text shorter than 2 or longer than 128 characters. */
function fit(text: string): string | undefined {
  const t = text.trim();
  if (!t) return undefined;
  if (t.length === 1) return `${t}\u2800`;
  if (t.length <= 128) return t;
  let out = '';
  for (const ch of t) {
    if (out.length + ch.length > 127) break;
    out += ch;
  }
  return `${out}…`;
}

export interface ActivityInput {
  kind: PresenceKind;
  vars: PresenceVars;
  report: Pick<PresenceReport, 'playing' | 'positionSec' | 'durationSec' | 'speed'>;
  /** Public https cover, when one is known. */
  artworkUrl: string | null;
}

/** False when the user chose not to put this playback on their profile; nothing about it may then leave the computer. */
export function isShared(kind: PresenceKind, playing: boolean, p: PresenceSettings): boolean {
  if (kind === 'music' ? !p.shareMusic : !p.shareVideo) return false;
  return playing || p.whenPaused !== 'hide';
}

const clock = (sec: number): string => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`;
};

/** "Episode 8", "Ep. 08" or "8" as the title of episode 8 says nothing the number doesn't. */
const restatesNumber = (title: string, episode: unknown): boolean => {
  const m = /^(?:(?:episode|ep\.?|e)\s*)?0*(\d+)$/i.exec(title.trim());
  return !!m && Number(m[1]) === Number(episode);
};

/** The activity to show, or null when this playback should not appear on the profile. */
export function buildActivity(input: ActivityInput, p: PresenceSettings, nowMs: number): DiscordActivity | null {
  const { kind, report } = input;
  if (!isShared(kind, report.playing, p)) return null;

  const at = Math.min(Math.max(0, report.positionSec), report.durationSec);
  const known = report.durationSec > 0;
  const vars: PresenceVars = {
    ...input.vars,
    ...(kind === 'episode' && restatesNumber(String(input.vars.title ?? ''), input.vars.episode) ? { title: '' } : {}),
    ...(known ? { position: clock(at), duration: clock(report.durationSec), remaining: clock(report.durationSec - at), percent: `${Math.floor((at / report.durationSec) * 100)}%` } : {})
  };

  const t = p.templates[kind];
  const details = renderTemplate(t.details, vars);
  let state = renderTemplate(t.state, vars);
  if (!report.playing) {
    // Discord's own timer keeps running on a paused status, so say where playback stopped.
    const paused = known && p.timeBar && !t.state.includes('{position}') ? `Paused at ${clock(at)} / ${clock(report.durationSec)}` : 'Paused';
    state = state ? `${paused} · ${state}` : paused;
  }

  const statusLine = p.statusLine === 'auto' ? (kind === 'music' && state && report.playing ? 'state' : 'details') : p.statusLine;
  const activity: DiscordActivity = {
    type: kind === 'music' ? 2 : 3,
    status_display_type: statusLine === 'app' ? 0 : statusLine === 'state' ? 1 : 2,
    instance: false
  };
  const d = fit(details), s = fit(state);
  if (d) activity.details = d;
  if (s) activity.state = s;

  if (report.playing && p.timeBar && report.durationSec > 0) {
    const speed = report.speed > 0 ? report.speed : 1;
    const position = Math.min(Math.max(0, report.positionSec), report.durationSec);
    const start = Math.round(nowMs - (position / speed) * 1000);
    activity.timestamps = { start, end: Math.round(start + (report.durationSec / speed) * 1000) };
  }

  if (p.artwork !== 'none') {
    const cover = p.artwork === 'cover' && input.artworkUrl && /^https:\/\//.test(input.artworkUrl) && input.artworkUrl.length <= 256 ? input.artworkUrl : null;
    const hover = fit(renderTemplate(t.hover, vars));
    activity.assets = { large_image: cover ?? PRESENCE_LOGO_URL, ...(hover ? { large_text: hover } : {}) };
    if (cover) Object.assign(activity.assets, { small_image: PRESENCE_LOGO_URL, small_text: 'Gravity' });
  }
  return activity;
}

/** True when two activities would look the same on Discord (a couple of seconds of clock drift aside). */
export function sameActivity(a: DiscordActivity | null, b: DiscordActivity | null): boolean {
  if (!a || !b) return a === b;
  const { timestamps: at, ...ar } = a;
  const { timestamps: bt, ...br } = b;
  if (JSON.stringify(ar) !== JSON.stringify(br)) return false;
  if (!at || !bt) return at === bt;
  return Math.abs(at.start - bt.start) < 2500 && Math.abs(at.end - bt.end) < 2500;
}

/**
 * Keeps the user's Discord profile in step with what is playing. The renderer reports playback by media
 * id; this looks the item up, builds the activity and sends it over the local Discord socket.
 *
 * Nothing is connected or sent unless the feature is on. Updates are spaced out (Discord allows about
 * five per 20 seconds) and identical ones are dropped.
 */
import type { Settings } from '@shared/settings';
import {
  appIdOf, buildActivity, isShared, LIVE_PLACEHOLDERS, sameActivity, validAppId,
  type DiscordActivity, type PresenceKind, type PresenceReport, type PresenceStatus
} from '@shared/presence';
import { DiscordRefused, type PresenceClient } from './ipc';
import { artworkKey, type ArtworkSubject } from './artwork';
import { logger } from '../log';

const log = logger('discord');
const MIN_GAP_MS = 4000;
const RETRY_MS = 15_000;
/** How often a status that spells out the position is sent again while playing; well inside Discord's limit. */
const LIVE_MS = 15_000;
/** After this a cover is resolved again (cheap: network answers are cached), so a corrected match shows up. */
const COVER_TTL_MS = 5 * 60_000;
/** A failed cover search is not repeated for this long. */
const COVER_RETRY_MS = 60_000;

type Row = Record<string, unknown>;

export interface PresenceDeps {
  settings: () => Settings;
  getRow: (id: number) => Row | undefined;
  artwork: (subject: ArtworkSubject) => Promise<string | null>;
  client: () => PresenceClient;
  emit: (status: PresenceStatus) => void;
  now?: () => number;
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : null);

export function subjectOf(row: Row): ArtworkSubject {
  const kind: PresenceKind = row.kind === 'audio' ? 'music' : row.vclass === 'episode' && str(row.series) ? 'episode' : 'movie';
  return {
    kind, mediaId: num(row.id)!, clip: row.vclass === 'clip',
    title: str(row.title) ?? str(row.file_name) ?? '', year: num(row.year),
    series: str(row.series), seriesKey: str(row.series_key), season: num(row.season),
    artist: str(row.artist) ?? str(row.album_artist), album: str(row.album), albumKey: str(row.album_key)
  };
}

export class PresenceService {
  private report: PresenceReport | null = null;
  /** When the report arrived, so a delayed or retried send still has the right position. */
  private reportedAt = 0;
  private client: PresenceClient | null = null;
  private clientId = '';
  private sent: DiscordActivity | null = null;
  private sentAt = -Infinity;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private closed = false;
  private status: PresenceStatus = { state: 'off', user: null, message: null, sharing: null };
  /** Covers by album/season/film. A null url means we looked and found none. */
  private covers = new Map<string, { url: string | null; at: number }>();
  private looking = new Set<string>();

  constructor(private readonly deps: PresenceDeps) {}

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  getStatus(): PresenceStatus { return this.status; }

  update(report: PresenceReport | null): void {
    this.report = report && Number.isInteger(report.mediaId) && Number.isFinite(report.positionSec) && Number.isFinite(report.durationSec) ? report : null;
    this.reportedAt = this.now();
    this.schedule(0);
  }

  /** Call after settings change: applies the new text, connects or disconnects. */
  refresh(): void {
    this.covers.clear();
    this.schedule(0);
  }

  /** Discord clears the presence by itself when the socket closes. */
  close(): void {
    this.closed = true;
    this.clearTimer();
    this.disconnect();
  }

  /** Resolves once no update is in progress (used by tests). */
  async settled(): Promise<void> {
    while (this.running) await this.running;
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(delayMs: number): void {
    if (this.closed) return;
    this.clearTimer();
    if (delayMs > 0) { this.timer = setTimeout(() => { this.timer = null; this.schedule(0); }, delayMs); return; }
    if (this.running) { this.again = true; return; }
    this.running = this.flush()
      .catch((err: Error) => this.failed(err))
      .finally(() => {
        this.running = null;
        if (this.again) { this.again = false; this.schedule(0); }
      });
  }

  private failed(err: Error): void {
    log.warn('Presence update failed:', err.message);
    const running = this.client != null && this.status.state === 'connected';
    this.disconnect();
    // A wrong application ID fails the same way every time; wait for the setting to change.
    const badId = /client.?id/i.test(err.message);
    this.setStatus({
      state: badId ? 'error' : 'unavailable', user: null, sharing: null,
      message: badId ? 'Discord rejected the application ID. Check it against the developer portal.' : running ? 'Lost the connection to Discord.' : err.message
    });
    if (!badId && this.report) this.schedule(RETRY_MS);
  }

  private disconnect(): void {
    const c = this.client;
    this.client = null;
    this.sent = null;
    c?.close();
  }

  private setStatus(next: PresenceStatus): void {
    if (JSON.stringify(next) === JSON.stringify(this.status)) return;
    this.status = next;
    this.deps.emit(next);
  }

  private async flush(): Promise<void> {
    const settings = this.deps.settings();
    const p = settings.presence;
    if (!p.enabled) {
      this.disconnect();
      this.setStatus({ state: 'off', user: null, message: null, sharing: null });
      return;
    }
    const id = appIdOf(p);
    if (!validAppId(id)) {
      this.disconnect();
      this.setStatus({ state: 'needs-app-id', user: null, message: null, sharing: null });
      return;
    }
    if (this.client && this.clientId !== id) this.disconnect();

    const activity = this.build(settings);
    if (!this.client) {
      if (!activity) {
        this.setStatus({ state: 'idle', user: null, message: null, sharing: null });
        return;
      }
      this.setStatus({ state: 'connecting', user: null, message: null, sharing: null });
      const client = this.deps.client();
      this.client = client;
      this.clientId = id;
      client.on('disconnect', () => {
        if (this.client !== client) return;
        this.disconnect();
        this.setStatus({ state: 'unavailable', user: null, sharing: null, message: 'Lost the connection to Discord.' });
        if (this.report) this.schedule(RETRY_MS);
      });
      const { user } = await client.connect(id);
      if (this.client !== client) return;
      this.setStatus({ state: 'connected', user, message: null, sharing: null });
      // Settings or playback may have moved on during the handshake: start over rather than send what was built before it.
      this.again = true;
      return;
    }

    // Comes back round for templates that show the position; a new report or setting replaces this timer.
    const live = !!activity && !!this.report?.playing && Object.values(p.templates).some((t) => LIVE_PLACEHOLDERS.test(t.details + t.state + t.hover));
    if (sameActivity(activity, this.sent)) { if (live) this.schedule(LIVE_MS); return; }
    const wait = this.sentAt + MIN_GAP_MS - this.now();
    if (wait > 0) { this.schedule(wait); return; }
    this.sentAt = this.now();
    const client = this.client;
    try {
      await client!.setActivity(activity);
    } catch (err) {
      if (!(err instanceof DiscordRefused)) throw err;
      // The connection is fine; only this update was turned down. Don't send the same one again.
      log.warn('Discord refused the status:', err.message);
      this.sent = activity;
      this.setStatus({ ...this.status, sharing: null, message: `Discord refused the status: ${err.message}` });
      return;
    }
    if (this.client !== client) return;
    this.sent = activity;
    this.showSharing(activity);
    if (live) this.schedule(LIVE_MS);
  }

  private showSharing(a: DiscordActivity | null): void {
    this.setStatus({ ...this.status, state: 'connected', message: null, sharing: a ? { details: a.details ?? '', state: a.state ?? '' } : null });
  }

  private build(settings: Settings): DiscordActivity | null {
    const report = this.report;
    if (!report) return null;
    const row = this.deps.getRow(report.mediaId);
    if (!row) return null;
    const s = subjectOf(row);
    if (!isShared(s.kind, report.playing, settings.presence)) return null;
    const now = this.now();
    const elapsed = report.playing ? ((now - this.reportedAt) / 1000) * (report.speed || 1) : 0;
    return buildActivity({
      kind: s.kind,
      vars: { title: s.title, series: s.series, season: s.season, episode: num(row.episode), year: s.year, genre: str(row.genre), artist: s.artist, album: s.album },
      report: { ...report, positionSec: report.positionSec + elapsed },
      artworkUrl: settings.presence.artwork === 'cover' ? this.cover(s) : null
    }, settings.presence, now);
  }

  /** The cached cover, or null for now while it is looked up in the background. */
  private cover(subject: ArtworkSubject): string | null {
    const key = artworkKey(subject);
    const known = this.covers.get(key);
    if (known && this.now() - known.at < COVER_TTL_MS) return known.url;
    if (!this.looking.has(key)) {
      this.looking.add(key);
      this.deps.artwork(subject)
        .then((url) => { this.covers.set(key, { url, at: this.now() }); if (url !== (known?.url ?? null)) this.schedule(0); })
        // Offline or rate limited: try again after a short while.
        .catch((err: Error) => {
          log.warn('Cover lookup failed:', err.message);
          this.covers.set(key, { url: known?.url ?? null, at: this.now() - COVER_TTL_MS + COVER_RETRY_MS });
        })
        .finally(() => this.looking.delete(key));
    }
    return known?.url ?? null;
  }
}

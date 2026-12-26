import type { DatabaseSync } from 'node:sqlite';
import { logger } from '../log';

const log = logger('db');

/**
 * A named, additive schema change applied on top of the v2 baseline in `database.ts`.
 *
 * Features that land independently cannot agree on a shared `user_version` number, so each one registers a
 * uniquely named migration here instead. Applied names are recorded in `schema_migrations`; a database that has seen
 * none, some or all of them (in any merge order) converges on the same schema.
 */
export interface Migration {
  /** Unique and permanent, e.g. `01-episode-metadata`. Never rename a migration that has shipped. */
  name: string;
  /** Must be idempotent (`CREATE TABLE IF NOT EXISTS …`) and may only create objects this migration owns. */
  sql: string;
}

/**
 * One slot per feature, separated by blank lines so that independent branches add their entry without textual
 * conflicts. Add `{ name, sql }` under your marker; do not reorder or edit another feature's entry.
 */
export const MIGRATIONS: readonly Migration[] = [
  // [01] episode metadata
  {
    name: '01-episode-metadata',
    // One row per episode of a matched show. series_key is media.series_key / meta_match.key (lower-cased series name);
    // provider + ext_id say which match the row came from, so rows from a replaced match can be told apart and dropped.
    sql: `
      CREATE TABLE IF NOT EXISTS meta_episode (
        series_key TEXT NOT NULL,
        season INTEGER NOT NULL,
        episode INTEGER NOT NULL,
        provider TEXT NOT NULL,
        ext_id TEXT NOT NULL,
        title TEXT,
        plot TEXT,
        air_date TEXT,
        fetched_at INTEGER NOT NULL,
        PRIMARY KEY (series_key, season, episode)
      ) WITHOUT ROWID;
    `
  },

  // [03] smart playlists
  {
    name: '03-smart-playlists',
    sql: `
      CREATE TABLE IF NOT EXISTS smart_playlists (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        definition TEXT NOT NULL CHECK (json_valid(definition)),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `
  },

  // [04] watchlist and Up Next
  {
    name: '04-watchlist',
    sql: `
      CREATE TABLE IF NOT EXISTS watchlist (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        media_id INTEGER REFERENCES media(id) ON DELETE CASCADE,
        series_key TEXT,
        title TEXT NOT NULL DEFAULT '',
        added_at INTEGER NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        CHECK ((kind = 'movie' AND media_id IS NOT NULL AND series_key IS NULL)
            OR (kind = 'show' AND series_key IS NOT NULL AND media_id IS NULL))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS watchlist_movie ON watchlist(media_id) WHERE media_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS watchlist_show ON watchlist(series_key) WHERE series_key IS NOT NULL;
      CREATE TABLE IF NOT EXISTS show_tracking (
        series_key TEXT PRIMARY KEY,
        seen_at INTEGER,
        hidden_at INTEGER
      ) WITHOUT ROWID;
      -- Shows already watched when this feature first appears start with nothing "new": without this, every
      -- episode scanned after the user's first play would badge on the first launch.
      INSERT OR IGNORE INTO show_tracking (series_key, seen_at)
        SELECT DISTINCT m.series_key, CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER)
        FROM media m JOIN state s ON s.media_id = m.id
        WHERE m.kind = 'video' AND m.vclass = 'episode' AND m.series_key IS NOT NULL
          AND (s.last_played_at IS NOT NULL OR s.completed = 1 OR s.position > 10);
    `
  },

  // [12] anime seasons and extras
  {
    name: '12-reparse-video-names',
    // The name parser now reads seasons off folders and files ("One-Punch Man S3", "Black Clover S01 1080p") and files
    // extras under season 0. Making every video and folder look changed has the next scan read them again; ids, play
    // state and artwork stay (rows are matched by path). A library without videos is untouched.
    sql: `
      UPDATE media SET mtime_ms = 0 WHERE kind = 'video';
      UPDATE dirs SET mtime_ms = 0;
    `
  },

  // [13] subtitle tools
  {
    name: '13-subtitle-timing',
    // The per-title delay already lives in state.subtitle_delay; the drift multiplier gets its own table.
    sql: `
      CREATE TABLE IF NOT EXISTS subtitle_timing (
        media_id INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
        rate REAL NOT NULL
      );
    `
  },

  // [14] library indexes
  {
    name: '14-library-indexes',
    // Browse counts group a root's media by kind; this index answers them without reading the rows. Purging media
    // cascades to playlist entries, which had no index on media_id and were searched in full for every deleted row.
    sql: `
      CREATE INDEX IF NOT EXISTS media_root_missing_kind ON media(root_id, missing, kind);
      CREATE INDEX IF NOT EXISTS playlist_items_media ON playlist_items(media_id);
    `
  },

  // [15] names cut inside a bracket
  {
    name: '15-reparse-unclosed-brackets',
    // "Show (BD 1080p)" used to be stored as "Show (BD". Only those videos and their folders are read again.
    sql: `
      UPDATE dirs SET mtime_ms = 0 WHERE path IN (SELECT dir FROM media WHERE kind = 'video'
        AND (series LIKE '%(%' AND series NOT LIKE '%)%' OR title LIKE '%(%' AND title NOT LIKE '%)%'));
      UPDATE media SET mtime_ms = 0 WHERE kind = 'video'
        AND (series LIKE '%(%' AND series NOT LIKE '%)%' OR title LIKE '%(%' AND title NOT LIKE '%)%');
    `
  },

  // [16] uploader watermarks
  {
    name: '16-reparse-watermarks',
    // Titles such as "The Sorrowful Battle! -DBD-Raws" are read again now that the parser drops the uploader's name.
    sql: `
      UPDATE dirs SET mtime_ms = 0 WHERE path IN (SELECT dir FROM media WHERE kind = 'video'
        AND (title LIKE '%raws%' OR series LIKE '%raws%'));
      UPDATE media SET mtime_ms = 0 WHERE kind = 'video' AND (title LIKE '%raws%' OR series LIKE '%raws%');
    `
  },

  // [17] episode images, remembered auto-match misses, artwork retry
  {
    name: '17-meta-auto-match',
    // meta_still: online image per episode; season -1 / episode -1 holds the show's wide backdrop ('' = it has none).
    // meta_skip: what auto-match already tried with `sig` providers and should not look up again for a while.
    // Videos whose artwork failed once were left blank for good; they are read again.
    sql: `
      CREATE TABLE IF NOT EXISTS meta_still (
        series_key TEXT NOT NULL, season INTEGER NOT NULL, episode INTEGER NOT NULL, url TEXT NOT NULL,
        PRIMARY KEY (series_key, season, episode)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS meta_skip (
        kind TEXT NOT NULL, key TEXT NOT NULL, sig TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY (kind, key)
      ) WITHOUT ROWID;
      UPDATE dirs SET mtime_ms = 0 WHERE path IN (SELECT dir FROM media WHERE kind = 'video' AND art_src IS NULL);
      UPDATE media SET mtime_ms = 0 WHERE kind = 'video' AND art_src IS NULL;
    `
  }
];

const NAME = /^[a-z0-9][a-z0-9-]*$/;

/** Apply every migration in `migrations` that this database has not recorded yet. Returns the names applied. */
export function runMigrations(raw: DatabaseSync, migrations: readonly Migration[] = MIGRATIONS, now: () => number = Date.now): string[] {
  const names = new Set<string>();
  for (const m of migrations) {
    if (!NAME.test(m.name)) throw new Error(`Invalid migration name "${m.name}"`);
    if (names.has(m.name)) throw new Error(`Duplicate migration "${m.name}"`);
    names.add(m.name);
  }

  raw.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const done = new Set((raw.prepare('SELECT name FROM schema_migrations').all() as { name: string }[]).map((r) => r.name));

  const applied: string[] = [];
  for (const m of migrations) {
    if (done.has(m.name)) continue;
    raw.exec('BEGIN');
    try {
      raw.exec(m.sql);
      raw.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(m.name, now());
      raw.exec('COMMIT');
    } catch (err) {
      raw.exec('ROLLBACK');
      throw new Error(`Migration ${m.name} failed: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    applied.push(m.name);
    log.info(`Applied migration ${m.name}`);
  }
  return applied;
}

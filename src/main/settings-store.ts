import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { clampSettings, DEFAULT_SETTINGS, mergeSettings, type Settings } from '@shared/settings';
import type { DeepPartial } from '@shared/ipc';
import { logger } from './log';

const log = logger('settings');

/** Whether one part of the settings differs between two snapshots, so a listener can react to its own keys only. */
export function changedIn(next: Settings, prev: Settings, pick: (s: Settings) => unknown): boolean {
  return JSON.stringify(pick(next)) !== JSON.stringify(pick(prev));
}

/**
 * JSON-file backed settings. Reads are synchronous (it is a small file read once at startup);
 * writes are debounced and atomic (temp file + rename) so a crash can't corrupt the config.
 * `changed` fires only when the stored values really change, with (current, previous).
 */
export class SettingsStore extends EventEmitter {
  private current: Settings;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly file: string) {
    super();
    this.current = this.load();
  }

  private load(): Settings {
    const base = structuredClone(DEFAULT_SETTINGS);
    if (!existsSync(this.file)) return base;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as unknown;
      return clampSettings(mergeSettings(base, raw));
    } catch (err) {
      log.warn('Could not read settings, using defaults:', err);
      try { renameSync(this.file, `${this.file}.corrupt-${Date.now()}`); } catch { /* ignore */ }
      return base;
    }
  }

  get(): Settings {
    return this.current;
  }

  set(patch: DeepPartial<Settings>): Settings {
    const prev = this.current;
    // Replace-style keys: arrays and free-form records come from the patch wholesale.
    this.current = clampSettings(mergeSettings(structuredClone(this.current), patch));
    return this.commit(prev);
  }

  replace(next: Settings): Settings {
    const prev = this.current;
    this.current = clampSettings(mergeSettings(structuredClone(DEFAULT_SETTINGS), next));
    return this.commit(prev);
  }

  reset(): Settings {
    return this.replace(structuredClone(DEFAULT_SETTINGS));
  }

  /** Saves and announces a change. Writing the same values again (e.g. window bounds on startup) does nothing. */
  private commit(prev: Settings): Settings {
    if (JSON.stringify(prev) === JSON.stringify(this.current)) return this.current;
    this.scheduleSave();
    this.emit('changed', this.current, prev);
    return this.current;
  }

  private scheduleSave(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 400);
  }

  flush(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    try {
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.current, null, 2));
      renameSync(tmp, this.file);
    } catch (err) {
      log.error('Failed to save settings', err);
    }
  }
}

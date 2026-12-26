/**
 * What the music queue remembers between launches, and how it is put back.
 *
 * Pure and free of DOM access, so it can be unit tested. The engine supplies the storage and the
 * library lookup. Songs are stored by id only: the library is the source of truth for their details,
 * and a song that has since gone is simply dropped on restore.
 */
import type { MediaItem } from '@shared/types';

export type SessionRepeat = 'off' | 'all' | 'one';

export const SESSION_KEY = 'gravity.music.session';
const VERSION = 1;
/** Longer lists are treated as corrupt rather than parsed. */
const MAX_QUEUE = 20_000;
const REPEATS: readonly SessionRepeat[] = ['off', 'all', 'one'];

export interface SavedSession {
  v: typeof VERSION;
  queue: number[];
  original: number[];
  index: number;
  /** Seconds into the current song. */
  position: number;
  shuffle: boolean;
  repeat: SessionRepeat;
}

/** The queue as the engine holds it. */
export interface SessionState {
  queue: readonly { id: number }[];
  original: readonly { id: number }[];
  index: number;
  position: number;
  shuffle: boolean;
  repeat: SessionRepeat;
}

export interface RestoredSession {
  queue: MediaItem[];
  original: MediaItem[];
  index: number;
  position: number;
  shuffle: boolean;
  repeat: SessionRepeat;
}

/** The part of the Web Storage API this module uses. */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** An array of song ids, or null when the value is not one. */
function idList(v: unknown): number[] | null {
  if (!Array.isArray(v) || v.length > MAX_QUEUE || !v.every(isId)) return null;
  return v as number[];
}

function clampIndex(i: number, length: number): number {
  if (length <= 0) return 0;
  const n = Number.isFinite(i) ? Math.trunc(i) : 0;
  return Math.min(length - 1, Math.max(0, n));
}

/** A playback position in seconds, or 0 when the value cannot be one. */
const sanePosition = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v * 10) / 10 : 0);

const repeatOf = (v: unknown): SessionRepeat => ((REPEATS as readonly unknown[]).includes(v) ? (v as SessionRepeat) : 'off');

/** The snapshot to store, or null for an empty queue (which clears the saved session). */
export function serialiseSession(s: SessionState): SavedSession | null {
  if (s.queue.length === 0) return null;
  const queue = s.queue.map((m) => m.id);
  // With shuffle off the queue already is the original order.
  const original = s.shuffle && s.original.length > 0 ? s.original.map((m) => m.id) : queue;
  return {
    v: VERSION,
    queue,
    original,
    index: clampIndex(s.index, queue.length),
    position: sanePosition(s.position),
    shuffle: s.shuffle === true,
    repeat: repeatOf(s.repeat)
  };
}

/** Read stored JSON. Anything unexpected (wrong version, bad types, broken JSON) gives null. */
export function parseSession(raw: string | null | undefined): SavedSession | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (d.v !== VERSION) return null;
  const queue = idList(d.queue);
  if (!queue || queue.length === 0) return null;
  const original = idList(d.original) ?? [];
  return {
    v: VERSION,
    queue,
    original: original.length > 0 ? original : queue,
    index: clampIndex(typeof d.index === 'number' ? d.index : 0, queue.length),
    position: sanePosition(d.position),
    shuffle: d.shuffle === true,
    repeat: repeatOf(d.repeat)
  };
}

/**
 * Put a saved queue back from the library's answer. Keeps the saved order, drops songs that are gone
 * (or are no longer playable audio), and points the index at the song that was playing, or at the
 * next song that survived. The position only carries over when the same song is still there.
 */
export function rebuildSession(saved: SavedSession, items: readonly MediaItem[]): RestoredSession | null {
  const byId = new Map<number, MediaItem>();
  for (const it of items) if (it.kind === 'audio' && !it.missing) byId.set(it.id, it);

  const queue: MediaItem[] = [];
  let index = -1;
  let playingKept = false;
  saved.queue.forEach((id, k) => {
    const item = byId.get(id);
    if (!item) return;
    if (index < 0 && k >= saved.index) {
      index = queue.length;
      playingKept = k === saved.index;
    }
    queue.push(item);
  });
  if (queue.length === 0) return null;
  // Every song from the saved one onwards is gone: fall back to the last one left.
  if (index < 0) index = queue.length - 1;

  let position = playingKept ? saved.position : 0;
  const duration = queue[index]!.durationSec;
  if (duration > 0 && position >= duration - 1) position = 0; // it had finished: start it again

  const kept: MediaItem[] = [];
  for (const id of saved.original) {
    const item = byId.get(id);
    if (item) kept.push(item);
  }
  return {
    queue,
    original: saved.shuffle && kept.length > 0 ? kept : queue.slice(),
    index,
    position,
    shuffle: saved.shuffle,
    repeat: saved.repeat
  };
}

/** Every song id the saved session refers to, once each, for one library lookup. */
export function sessionIds(saved: SavedSession): number[] {
  return [...new Set([...saved.queue, ...saved.original])];
}

/** Read the saved session. A missing or throwing store, or corrupt contents, all count as nothing saved. */
export function readSession(storage: KeyValueStorage | null | undefined): SavedSession | null {
  try {
    return parseSession(storage?.getItem(SESSION_KEY) ?? null);
  } catch {
    return null;
  }
}

/** Store the session, or remove it when there is nothing to keep. Storage errors are ignored. */
export function writeSession(storage: KeyValueStorage | null | undefined, session: SavedSession | null): void {
  try {
    if (!storage) return;
    if (session) storage.setItem(SESSION_KEY, JSON.stringify(session));
    else storage.removeItem(SESSION_KEY);
  } catch {
    // Quota exceeded or storage disabled: losing the saved queue is harmless.
  }
}

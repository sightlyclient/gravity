import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, posix, relative, sep } from 'node:path';
import { TextDecoder } from 'node:util';
import { parseM3U, serializeM3U } from '@shared/m3u';
import type { Playlist } from '@shared/types';
import type { Db } from '../db/database';
import type { PlaylistRepo } from '../db/playlists';

// M3U / M3U8 playlist files. Pure Node (no electron): the dialogs live in main/ipc.ts.

/** Playlist files over this size are refused, so a wrong file cannot stall an import. */
export const M3U_MAX_BYTES = 5 * 1024 * 1024;

export interface M3uImportResult { playlist: Playlist; matched: number; missing: number }

export interface M3uImportDeps {
  db: Db;
  playlists: PlaylistRepo;
  /** Ignore case when comparing paths. Defaults to true on Windows, where the file system does too. */
  caseInsensitive?: boolean;
}

/** `http://`, `https://`, `rtsp://` and other stream addresses. A drive letter is never followed by `//`. */
const STREAM_URL = /^[a-z][a-z0-9+.-]+:\/\//i;

/**
 * Reads a playlist as text: UTF-8 when valid. Legacy .m3u files that are not valid UTF-8
 * (usually a Windows code page) are read as latin1, so every byte stays readable.
 */
async function readM3uText(file: string): Promise<string> {
  const { size } = await stat(file);
  if (size > M3U_MAX_BYTES) throw new Error('This playlist is over 5 MB. Gravity only imports playlist files up to 5 MB.');
  const bytes = await readFile(file);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return extname(file).toLowerCase() === '.m3u8' ? bytes.toString('utf8') : bytes.toString('latin1');
  }
}

/** A path as a forward-slash key with `.` and `..` resolved, lower-cased when comparing without case. */
function keyOf(path: string, ci: boolean): string {
  const key = posix.normalize(path.replace(/\\/g, '/'));
  return ci ? key.toLowerCase() : key;
}

/** The file name of a key, lower-cased. The name fallback never depends on case. */
const leafName = (key: string) => key.slice(key.lastIndexOf('/') + 1).toLowerCase();

/** The name of the folder a key sits in, lower-cased. */
const folderName = (key: string) => (key.split('/').at(-2) ?? '').toLowerCase();

/** `file:///C:/x`, `file://localhost/x`, `file://server/share/x` and percent-encoded forms, as plain paths. */
function fileUrlToPath(url: string): string {
  let rest = url.slice('file:'.length);
  if (rest.startsWith('//')) {
    rest = rest.slice(2);
    if (/^localhost(\/|$)/i.test(rest)) rest = rest.slice('localhost'.length);
    else if (!rest.startsWith('/')) rest = `//${rest}`; // file://server/share is a UNC path
  }
  let path = rest;
  try { path = decodeURIComponent(rest); } catch { /* not valid percent-encoding: keep it as written */ }
  return /^\/[a-z]:/i.test(path) ? path.slice(1) : path; // file:///C:/x becomes C:/x
}

/** The absolute key an M3U entry names, or null for streams and anything that cannot be a local file. */
function entryKey(entry: string, baseKey: string, ci: boolean): string | null {
  let p = entry.trim();
  if (/^file:/i.test(p)) p = fileUrlToPath(p);
  else if (STREAM_URL.test(p)) return null;
  const slashed = p.replace(/\\/g, '/');
  if (!slashed) return null;
  const absolute = slashed.startsWith('/') || /^[a-z]:\//i.test(slashed);
  return keyOf(absolute ? slashed : posix.join(baseKey, slashed), ci);
}

interface LibraryIndex {
  /** Full path key to media id. */
  byPath: Map<string, number>;
  /** Lower-cased file name to every library item with that name. */
  byName: Map<string, { id: number; folder: string }[]>;
}

/** Audio and video that are on disk now: the only things a playlist entry can resolve to. */
function libraryIndex(db: Db, ci: boolean): LibraryIndex {
  const byPath = new Map<string, number>();
  const byName = new Map<string, { id: number; folder: string }[]>();
  const rows = db.all<{ id: number; path: string }>(
    "SELECT id, path FROM media WHERE kind IN ('audio', 'video') AND missing = 0 ORDER BY id"
  );
  for (const row of rows) {
    const key = keyOf(row.path, ci);
    const id = Number(row.id);
    if (!byPath.has(key)) byPath.set(key, id);
    const name = leafName(key);
    const item = { id, folder: folderName(key) };
    const same = byName.get(name);
    if (same) same.push(item);
    else byName.set(name, [item]);
  }
  return { byPath, byName };
}

/**
 * The library item an entry refers to: the same path first; otherwise the only item with that
 * file name; otherwise the only one with that name inside a folder of the same name (a playlist
 * made on another computer, where the drive or user folders differ but the layout does not).
 */
function resolve(key: string, index: LibraryIndex): number | null {
  const exact = index.byPath.get(key);
  if (exact !== undefined) return exact;
  const same = index.byName.get(leafName(key)) ?? [];
  if (same.length === 1) return same[0]!.id;
  const inFolder = same.filter((item) => item.folder === folderName(key));
  return inFolder.length === 1 ? inFolder[0]!.id : null;
}

/**
 * Imports an .m3u/.m3u8 file as a new playlist, keeping its order and duplicates. It only adds a
 * playlist: media files and library rows are never changed. Entries that are not in the library
 * (streams included) count as missing. Throws, creating nothing, when no entry matches.
 */
export async function importM3U(file: string, deps: M3uImportDeps): Promise<M3uImportResult> {
  const ci = deps.caseInsensitive ?? (process.platform === 'win32');
  const entries = parseM3U(await readM3uText(file)).filter((e) => e.path.trim() !== '');
  if (entries.length === 0) throw new Error('This playlist has no tracks in it.');
  const index = libraryIndex(deps.db, ci);
  const baseKey = keyOf(dirname(file), ci);
  const ids: number[] = [];
  for (const entry of entries) {
    const key = entryKey(entry.path, baseKey, ci);
    const id = key === null ? null : resolve(key, index);
    if (id !== null) ids.push(id);
  }
  if (ids.length === 0) {
    throw new Error(
      `None of the ${entries.length} tracks in this playlist are in your library. Add the folders that hold them, then import the playlist again.`
    );
  }
  const playlist = deps.playlists.create(basename(file).replace(/\.m3u8?$/i, ''), ids);
  return { playlist, matched: ids.length, missing: entries.length - ids.length };
}

/** `file` relative to `folder` when it lies inside that folder tree; null otherwise. */
function insideFolder(folder: string, file: string): string | null {
  if (!isAbsolute(file)) return null;
  const rel = relative(folder, file);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return rel;
}

/** A save name that ends in .m3u or .m3u8. Any other name gets .m3u8 appended, so a media file is never overwritten. */
function playlistTarget(chosen: string): string {
  return /\.m3u8?$/i.test(chosen) ? chosen : `${chosen}.m3u8`;
}

/** The default file name for a playlist: its name with characters file systems refuse removed, plus .m3u8. */
export function m3uSaveName(playlistName: string): string {
  const cleaned = playlistName
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\p{Cc}/gu, '')
    .trim()
    .slice(0, 100)
    .replace(/[. ]+$/, '');
  const safe = /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned) ? `_${cleaned}` : cleaned;
  return `${safe || 'Playlist'}.m3u8`;
}

/**
 * Writes a playlist as UTF-8 M3U8 and returns the path written (see playlistTarget). Media inside
 * the file's folder is written relative to it; everything else is written as an absolute path.
 */
export async function exportM3U(playlistId: number, chosen: string, playlists: PlaylistRepo): Promise<string> {
  playlists.get(playlistId); // throws "Playlist not found" before anything is written
  const target = playlistTarget(chosen);
  const folder = dirname(target);
  const lines = playlists.items(playlistId).map(({ item }) => ({
    path: insideFolder(folder, item.path) ?? item.path,
    title: item.title || item.fileName,
    artist: item.artist ?? item.albumArtist ?? null,
    durationSec: item.durationSec
  }));
  await writeFile(target, serializeM3U(lines), 'utf8');
  return target;
}

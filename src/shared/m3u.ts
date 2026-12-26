/**
 * M3U playlists, the plain-text format every player reads. Only the path, title and duration are kept;
 * other directives (#EXTGRP, #EXTVLCOPT, ...) are skipped.
 */

/** One track as written in an M3U file. Title and duration are absent when the file gives none. */
export interface M3uEntry { path: string; title?: string; durationSec?: number }

interface Extinf { title?: string; durationSec?: number }

export function parseM3U(text: string): M3uEntry[] {
  const entries: M3uEntry[] = [];
  let pending: Extinf | null = null;
  // Editors on Windows often write a byte-order mark, which would otherwise stick to the first path.
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    if (line.startsWith('#')) {
      if (line.startsWith('#EXTINF:')) pending = parseExtinf(line.slice('#EXTINF:'.length));
      continue;
    }
    // Paths are not normalised here: the caller decides how to resolve them.
    const entry: M3uEntry = { path: line };
    if (pending?.title !== undefined) entry.title = pending.title;
    if (pending?.durationSec !== undefined) entry.durationSec = pending.durationSec;
    entries.push(entry);
    pending = null;
  }
  return entries;
}

/** `<seconds>[ attributes],<title>`. The title may hold commas, so only the first unquoted comma ends the header. */
function parseExtinf(body: string): Extinf {
  let quoted = false;
  let comma = -1;
  for (let i = 0; i < body.length && comma < 0; i++) {
    if (body[i] === '"') quoted = !quoted;
    else if (body[i] === ',' && !quoted) comma = i;
  }
  const head = (comma < 0 ? body : body.slice(0, comma)).trim();
  const title = comma < 0 ? '' : body.slice(comma + 1).trim();
  const seconds = Number.parseFloat(head);
  const out: Extinf = {};
  if (title !== '') out.title = title;
  // -1 (or no number) means the length is unknown, as for a live stream.
  if (Number.isFinite(seconds) && seconds >= 0) out.durationSec = seconds;
  return out;
}

/** Writes a playlist that other players, and this app's own parser, can read back. */
export function serializeM3U(entries: readonly { path: string; title: string; artist?: string | null; durationSec: number }[]): string {
  const lines = ['#EXTM3U'];
  for (const e of entries) {
    const seconds = Number.isFinite(e.durationSec) && e.durationSec > 0 ? Math.round(e.durationSec) : -1;
    // A line break would end the #EXTINF header early, so titles are flattened onto one line.
    const name = oneLine(e.title) || stem(e.path);
    const artist = oneLine(e.artist ?? '');
    lines.push(`#EXTINF:${seconds},${artist ? `${artist} - ${name}` : name}`, e.path);
  }
  return `${lines.join('\n')}\n`;
}

function oneLine(s: string): string {
  return s.replace(/[\r\n]+/g, ' ').trim();
}

/** File name without its extension, for a track that has no title to show. */
function stem(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? '';
  return base.replace(/\.[^.]*$/, '');
}

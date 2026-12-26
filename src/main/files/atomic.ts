import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Writes `value` as JSON so a crash leaves either the old file or the new one, never a half-written mix.
 * The data goes to a temporary file beside the target, is flushed, then renamed over it.
 */
export function writeJsonAtomic(path: string, value: unknown): void {
  const tmp = `${path}.tmp-${randomBytes(4).toString('hex')}`;
  const data = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
  try {
    const fd = openSync(tmp, 'wx');
    try {
      for (let off = 0; off < data.length; ) off += writeSync(fd, data, off, data.length - off);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (err) {
    try {
      unlinkSync(tmp); // our own random name, never a user file
    } catch {
      /* it was never created */
    }
    throw err;
  }
  fsyncDir(dirname(path));
}

/** Makes renames and new files in `dir` durable. Windows cannot open a folder for this, so it is best effort there. */
export function fsyncDir(dir: string): void {
  try {
    const fd = openSync(dir, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    /* best effort */
  }
}

/**
 * Before a JSON file is replaced, moves it aside when it does not parse (or fails `valid`), so what was in it is kept.
 * Returns the new name, or null when there was nothing to keep. A file that cannot be read is an error, never overwritten.
 */
export function preserveCorrupt(path: string, valid: (value: unknown) => boolean = () => true, now = Date.now()): string | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  try {
    if (valid(JSON.parse(text))) return null;
  } catch {
    /* not JSON: corrupt */
  }
  const aside = `${path}.corrupt-${now}`;
  renameSync(path, aside);
  return aside;
}

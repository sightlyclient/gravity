import { randomBytes } from 'node:crypto';
import { closeSync, linkSync, lstatSync, openSync, renameSync, unlinkSync, type BigIntStats } from 'node:fs';
import { join } from 'node:path';

/**
 * The file system calls a move makes. Tests inject their own to fail or stop at any one of them.
 * lstat returns bigint fields so inode numbers compare exactly.
 */
export interface FsIo {
  lstatSync(path: string): BigIntStats;
  linkSync(from: string, to: string): void;
  unlinkSync(path: string): void;
  renameSync(from: string, to: string): void;
  /** Creates an empty file at `path`, failing with EEXIST when the name is taken. */
  claimSync?(path: string): void;
  /** Whether the volume holding `dir` supports hard links. Volumes without them (exFAT, FAT) also renumber files on rename. */
  hardLinks?(dir: string): boolean;
}

const claim = (path: string) => closeSync(openSync(path, 'wx'));

export const nodeFs: FsIo = {
  lstatSync: (path) => lstatSync(path, { bigint: true }),
  linkSync: (from, to) => linkSync(from, to),
  unlinkSync: (path) => unlinkSync(path),
  renameSync: (from, to) => renameSync(from, to),
  claimSync: claim,
  hardLinks: (dir) => {
    // Two empty files of our own, under a random name, removed straight away.
    const probe = join(dir, `.gravity-probe-${randomBytes(6).toString('hex')}`);
    try {
      claim(probe);
    } catch {
      return true; // the folder is not writable, so the rename itself will fail and report why
    }
    try {
      linkSync(probe, `${probe}-link`);
      unlinkSync(`${probe}-link`);
      return true;
    } catch {
      return false;
    } finally {
      try { unlinkSync(probe); } catch { /* an empty hidden file stays */ }
    }
  }
};

/**
 * The rename for volumes without hard links. The new name is first claimed with an empty file, so a program creating
 * the same name at that moment is refused (or makes us refuse) instead of being renamed over.
 */
function claimAndRename(from: string, to: string, io: FsIo): void {
  if (!io.claimSync) return io.renameSync(from, to);
  try {
    io.claimSync(to);
  } catch (err) {
    if (codeOf(err) === 'EEXIST') throw new Error(`${to} already exists`);
    throw err;
  }
  try {
    io.renameSync(from, to);
  } catch (err) {
    try {
      if (io.lstatSync(to).size === 0n) io.unlinkSync(to); // only ever the empty claim
    } catch {
      /* it stays: an empty file */
    }
    throw err;
  }
}

/**
 * Stands in for the process dying in the middle of a file operation (tests only).
 * Code that rolls back on errors must let it through: a dead process cannot roll back.
 */
export class SimulatedCrash extends Error {
  constructor(where: string) {
    super(`simulated crash before ${where}`);
    this.name = 'SimulatedCrash';
  }
}

/** Names that differ only in case or Unicode form are one entry on Windows and macOS. Comparing that way on Linux too is the stricter choice. */
export const pathKey = (p: string) => p.normalize('NFC').toLowerCase();

export const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | null)?.code;

/** The same entry on disk. Zero inode numbers mean the file system reports no ids, so nothing can be proven. */
export function sameFile(a: { dev: bigint; ino: bigint }, b: { dev: bigint; ino: bigint }): boolean {
  return a.ino !== 0n && a.ino === b.ino && a.dev === b.dev;
}

/** The entry at `path`, or null when nothing is there. Any other error (locked, unreadable) is thrown, never read as "absent". */
export function lstatOrNull(path: string, io: FsIo = nodeFs): BigIntStats | null {
  try {
    return io.lstatSync(path);
  } catch (err) {
    if (codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR') return null;
    throw err;
  }
}

/**
 * Moves `from` to `to` without ever replacing anything. renameSync overwrites on every platform, so the move is a hard
 * link to the new name (which fails if the name is taken) followed by an unlink of the old one.
 * File systems without hard links (exFAT, FAT, many network shares) claim the new name first, then rename onto the claim.
 */
export function safeMove(from: string, to: string, io: FsIo = nodeFs): void {
  const src = io.lstatSync(from); // throws ENOENT when `from` is gone
  const dst = lstatOrNull(to, io);
  if (dst) {
    // A case-only change on a case-insensitive disk: both spellings are the same entry, so renaming is the only way.
    if (sameFile(src, dst) && pathKey(from) === pathKey(to)) {
      io.renameSync(from, to);
      return;
    }
    throw new Error(`${to} already exists`);
  }
  // Symlinks and other non-regular entries cannot be hard linked: the check above is all the protection there is.
  if (!src.isFile()) {
    io.renameSync(from, to);
    return;
  }
  try {
    io.linkSync(from, to);
  } catch (err) {
    if (codeOf(err) === 'EEXIST') throw new Error(`${to} already exists`);
    // An error without an errno code is not "no hard links": it propagates rather than turning into a rename.
    if (!codeOf(err)) throw err;
    if (lstatOrNull(to, io)) throw new Error(`${to} already exists`);
    claimAndRename(from, to, io);
    return;
  }
  try {
    io.unlinkSync(from);
  } catch (err) {
    // `from` is locked. Drop the new name again, but only while `from` is verifiably still the same file.
    try {
      if (sameFile(io.lstatSync(from), src)) io.unlinkSync(to);
    } catch {
      /* both names stay; the batch recovery sorts them out */
    }
    throw err;
  }
}

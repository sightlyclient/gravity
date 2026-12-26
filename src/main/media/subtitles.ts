import { readFile, readdir } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { extOf, isSubtitleExt, kindOfExt } from '@shared/formats';
import { naturalCompare } from '@shared/natural-sort';
import { languageName, normalizeLang } from '@shared/playback-plan';
import { matchSidecar, parseSubtitleName, type SidecarMatch } from '@shared/subtitle-match';
import type { ProbeInfo, SubtitleTrack } from '@shared/types';
import type { SubtitleText } from '@shared/ipc';
import type { Ffmpeg } from './ffmpeg';

const TEXT_CODECS = new Set(['subrip', 'srt', 'ass', 'ssa', 'mov_text', 'webvtt', 'text', 'ttml', 'subviewer', 'microdvd', 'eia_608']);
const BITMAP_CODECS = new Set(['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub', 'pgssub', 'dvdsub']);
/** Folders beside a video that hold its subtitles, matched case-insensitively. */
const SUB_FOLDERS = new Set(['subs', 'subtitles', 'sub']);
const MAX_EXTERNAL_TRACKS = 100;

interface Candidate extends SidecarMatch {
  path: string;
  name: string;
  format: SubtitleTrack['format'];
}

/** Entries of a folder with their types; none when the folder cannot be read. */
const listDir = (folder: string): Promise<Dirent[]> => readdir(folder, { withFileTypes: true }).catch(() => []);
const isFolder = (e: Dirent): boolean => e.isDirectory() || e.isSymbolicLink();

/**
 * Subtitle files for a video: beside it ("Movie.en.srt"), in a Subs folder ("Subs/2_English.srt"),
 * one folder down inside that ("Subs/Movie/English.srt"), and in Gravity's own cache folders.
 */
export async function findExternalSubtitles(videoPath: string, extraFolders: string[] = []): Promise<SubtitleTrack[]> {
  const dir = dirname(videoPath);
  const videoName = basename(videoPath);
  const videoStem = basename(videoPath, extname(videoPath)).toLowerCase();
  const entries = await listDir(dir);
  const siblingVideoNames = entries
    .filter((e) => !e.isDirectory() && kindOfExt(extOf(e.name)) === 'video' && e.name !== videoName)
    .map((e) => e.name);

  const found: Candidate[] = [];
  const seen = new Set<string>();
  const add = (folder: string, name: string, match: SidecarMatch) => {
    const path = join(folder, name);
    if (seen.has(path)) return;
    seen.add(path);
    const ext = extOf(name);
    found.push({ ...match, path, name, format: ext === 'vtt' ? 'vtt' : ext === 'srt' ? 'srt' : 'ass' });
  };
  const scan = (folder: string, files: Dirent[], parentFolder: string | null, inSubsFolder: boolean) => {
    for (const e of files) {
      if (e.isDirectory() || !isSubtitleExt(extOf(e.name))) continue;
      const match = matchSidecar({ videoName, siblingVideoNames, subtitleName: e.name, parentFolder, inSubsFolder });
      if (match) add(folder, e.name, match);
    }
  };

  scan(dir, entries, null, false);
  for (const sub of entries.filter((e) => isFolder(e) && SUB_FOLDERS.has(e.name.toLowerCase()))) {
    const subDir = join(dir, sub.name);
    const subEntries = await listDir(subDir);
    scan(subDir, subEntries, null, true);
    for (const child of subEntries.filter(isFolder)) {
      const childDir = join(subDir, child.name);
      scan(childDir, await listDir(childDir), child.name, true);
    }
  }
  // Gravity's cache folders only hold files named after the video, so any name starting with its name is one of them.
  for (const folder of extraFolders) {
    for (const e of await listDir(folder)) {
      if (e.isDirectory() || !isSubtitleExt(extOf(e.name))) continue;
      const stem = basename(e.name, extname(e.name)).toLowerCase();
      if (stem.startsWith(videoStem)) add(folder, e.name, { score: 3, ...parseSubtitleName(stem.slice(videoStem.length)) });
    }
  }

  const ordered = found
    .sort((a, b) => b.score - a.score || compareLanguage(a.language, b.language) || Number(a.forced) - Number(b.forced) || naturalCompare(a.name, b.name))
    .slice(0, MAX_EXTERNAL_TRACKS);
  const bases = ordered.map((c) => [languageName(c.language) || 'Subtitles', c.forced ? 'Forced' : '', c.sdh ? 'SDH' : ''].filter(Boolean).join(' · '));
  const counts = new Map<string, number>();
  for (const b of bases) counts.set(b, (counts.get(b) ?? 0) + 1);
  return ordered.map((c, i): SubtitleTrack => {
    const base = bases[i]!;
    return {
      id: `ext:${c.path}`,
      label: counts.get(base)! > 1 ? `${base} · ${c.name}` : base,
      language: c.language,
      format: c.format,
      source: 'external',
      isDefault: false,
      isForced: c.forced,
      ref: c.path
    };
  });
}

/** Display-name order, with unknown languages last. */
function compareLanguage(a: string, b: string): number {
  return a && b ? languageName(a).localeCompare(languageName(b)) : Number(!a) - Number(!b);
}

export function embeddedSubtitleTracks(probe: ProbeInfo): SubtitleTrack[] {
  const subs = probe.streams.filter((s) => s.type === 'subtitle');
  return subs.map((s, n) => {
    const bitmap = BITMAP_CODECS.has(s.codec);
    const text = TEXT_CODECS.has(s.codec);
    const lang = languageName(s.language);
    return {
      id: `emb:${s.index}`,
      label: [lang || s.title || `Track ${n + 1}`, s.title && lang && s.title.toLowerCase() !== lang.toLowerCase() ? s.title : '', s.isForced ? 'Forced' : '', bitmap ? '(image)' : ''].filter(Boolean).join(' · '),
      language: s.language ? normalizeLang(s.language) : '',
      format: bitmap ? ('bitmap' as const) : s.codec === 'ass' || s.codec === 'ssa' ? ('ass' as const) : text ? ('srt' as const) : ('bitmap' as const),
      source: 'embedded' as const,
      isDefault: s.isDefault,
      isForced: s.isForced,
      ref: s.index
    };
  });
}

/** Decode legacy-encoded subtitle files: UTF-8/16 BOM → strict UTF-8 → a regional guess. */
export function decodeSubtitleBytes(buf: Buffer, languageHint = ''): string {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.toString('utf8').replace(/^﻿/, '');
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf).replace(/^﻿/, '');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf).replace(/^﻿/, '');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch { /* not UTF-8 */ }
  const lang = normalizeLang(languageHint);
  const label =
    lang === 'zh' ? 'gb18030' : lang === 'ja' ? 'shift_jis' : lang === 'ko' ? 'euc-kr' : lang === 'ru' || lang === 'uk' ? 'windows-1251' :
    lang === 'el' ? 'windows-1253' : lang === 'tr' ? 'windows-1254' : lang === 'he' ? 'windows-1255' : lang === 'ar' ? 'windows-1256' :
    lang === 'pl' || lang === 'cs' || lang === 'hu' || lang === 'ro' ? 'windows-1250' : 'windows-1252';
  try {
    return new TextDecoder(label).decode(buf);
  } catch {
    return buf.toString('latin1');
  }
}

export async function readSubtitle(ffmpeg: Ffmpeg, mediaPath: string, probe: ProbeInfo, trackId: string, extraFolders: string[] = []): Promise<SubtitleText> {
  if (trackId.startsWith('ext:')) {
    const file = trackId.slice(4);
    // Only files that were discovered next to the video can be read.
    const known = await findExternalSubtitles(mediaPath, extraFolders);
    const hit = known.find((t) => t.ref === file);
    if (!hit) throw new Error('Subtitle file not found');
    const buf = await readFile(file);
    if (buf.length > 20 * 1024 * 1024) throw new Error('Subtitle file too large');
    return { text: decodeSubtitleBytes(buf, hit.language), format: extOf(file) };
  }
  const index = Number(trackId.slice(4));
  const stream = probe.streams.find((s) => s.index === index && s.type === 'subtitle');
  if (!stream) throw new Error('Subtitle track not found');
  if (BITMAP_CODECS.has(stream.codec)) throw new Error('Image-based subtitles can only be burned into the picture');
  const asAss = stream.codec === 'ass' || stream.codec === 'ssa';
  const out = await ffmpeg.runBuffer(['-i', mediaPath, '-map', `0:${index}`, '-c:s', asAss ? 'ass' : 'srt', '-f', asAss ? 'ass' : 'srt', 'pipe:1'], 120_000);
  return { text: out.toString('utf8'), format: asAss ? 'ass' : 'srt' };
}

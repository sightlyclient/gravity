import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { isSubtitleExt, extOf } from '@shared/formats';
import { parseSubtitles } from '@shared/subtitles';
import { decodeSubtitleBytes } from '../media/subtitles';

const MAX_BYTES = 20 * 1024 * 1024;

/**
 * Keep a copy of a hand-picked subtitle file in the video's own cache folder, so it is listed every time
 * the video plays. The media folder is never written to, and an existing copy is never overwritten.
 */
export async function addSubtitleFile(videoPath: string, file: string, dir: string): Promise<string> {
  const ext = extOf(file);
  if (!isSubtitleExt(ext)) throw new Error('That isn’t a subtitle file Gravity can read (SRT, VTT, ASS or SSA)');
  const info = await stat(file);
  if (!info.isFile()) throw new Error('That isn’t a file');
  if (info.size > MAX_BYTES) throw new Error('Subtitle file too large');
  const data = await readFile(file);
  if (parseSubtitles(decodeSubtitleBytes(data), ext).length === 0) throw new Error('No subtitle lines found in that file');

  const video = basename(videoPath, extname(videoPath));
  const own = basename(file, extname(file));
  // Discovery matches on the video's name, so prefix it unless the file already starts with it.
  const rest = own.toLowerCase().startsWith(video.toLowerCase()) ? own.slice(video.length) : `.${own}`;
  await mkdir(dir, { recursive: true });
  for (let n = 1; n < 50; n++) {
    const target = join(dir, `${video}${rest.slice(0, 80)}${n > 1 ? `.${n}` : ''}.${ext}`);
    try {
      if ((await readFile(target)).equals(data)) return target;
    } catch {
      await writeFile(target, data, { flag: 'wx' });
      return target;
    }
  }
  throw new Error('Too many subtitle files with this name');
}

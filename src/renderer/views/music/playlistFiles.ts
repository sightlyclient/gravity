import { invoke } from '../../api';
import { useLibrary } from '../../state/library';
import { navigate } from '../../state/router';
import { toast } from '../../state/ui';
import { plural } from './format';

const fileName = (path: string) => path.split(/[\\/]/).pop() || path;

/**
 * Pick an M3U or M3U8 file, match its entries against the library and open the new playlist.
 * Cancelling the dialog does nothing. A file with no matching songs is reported as an error.
 */
export async function importPlaylistFlow(): Promise<void> {
  try {
    const result = await invoke('playlists:importM3U');
    if (!result) return;
    const { playlist, matched, missing } = result;
    await useLibrary.getState().refreshPlaylists();
    toast('success', `Imported “${playlist.name}”: ${plural(matched, 'song')} matched${missing > 0 ? `, ${missing} missing` : ''}.`);
    navigate({ name: 'playlist', id: playlist.id });
  } catch (err) {
    toast('error', (err as Error).message);
  }
}

/** Save a playlist as an M3U file, chosen through a save dialog. */
export async function exportPlaylistFlow(id: number): Promise<void> {
  try {
    const path = await invoke('playlists:exportM3U', id);
    if (path) toast('success', `Exported as ${fileName(path)}.`);
  } catch (err) {
    toast('error', (err as Error).message);
  }
}

import { anchorOf, isInFolder, newSection, type Section } from '@shared/sections';
import { invoke } from '../api';
import { useLibrary } from '../state/library';
import { navigate, sectionOf, useRouter } from '../state/router';
import { getSettings, useSettings } from '../state/settings';
import { toast, useUi, type MenuEntry } from '../state/ui';

const save = (sections: Section[]) => useSettings.getState().update({ sections });
const edit = (id: string, change: (s: Section) => Partial<Section>) => save(getSettings().sections.map((s) => (s.id === id ? { ...s, ...change(s) } : s)));

const askName = (title: string, value = '') => useUi.getState().prompt({ title, value, placeholder: 'Anime, Documentaries, Kids…', confirmLabel: value ? 'Rename' : 'Create' });

export async function createSection(): Promise<void> {
  const name = await askName('New Section');
  if (!name?.trim()) return;
  const section = newSection(`s${Date.now().toString(36)}`, name);
  save([...getSettings().sections, section]);
  navigate({ name: 'section', id: section.id });
}

export async function renameSection(id: string): Promise<void> {
  const name = await askName('Rename Section', getSettings().sections.find((s) => s.id === id)?.name);
  if (name?.trim()) edit(id, () => ({ name: name.trim() }));
}

export async function deleteSection(id: string): Promise<void> {
  const section = getSettings().sections.find((s) => s.id === id);
  if (!section) return;
  const ok = await useUi.getState().confirm({ title: `Delete “${section.name}”?`, message: 'Only the section is removed. Your files and library are not touched.', confirmLabel: 'Delete', destructive: true });
  if (!ok) return;
  save(getSettings().sections.filter((s) => s.id !== id));
  if (sectionOf(useRouter.getState().route) === `section:${id}`) navigate({ name: 'home' });
}

/** Link a folder to a section; a folder outside the library is added to it first so there is something to show. */
export async function addSectionFolder(id: string): Promise<void> {
  const path = await invoke('dialog:pickFolder', 'Choose a folder for this section');
  if (!path) return;
  try {
    const roots = useLibrary.getState().roots;
    if (!roots.some((r) => path === r.path || isInFolder(path, r.path))) await invoke('roots:add', path);
    edit(id, (s) => ({ folders: [...s.folders.filter((f) => f !== path), path] }));
    toast('success', 'Folder added to the section');
  } catch (err) {
    toast('error', (err as Error).message);
  }
}

export const removeSectionFolder = (id: string, folder: string) => edit(id, (s) => ({ folders: s.folders.filter((f) => f !== folder) }));

function move(id: string, dir: -1 | 1): void {
  const list = [...getSettings().sections];
  const i = list.findIndex((s) => s.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j]!, list[i]!];
  save(list);
}

export function showSectionMenu(e: React.MouseEvent, id: string): void {
  e.preventDefault();
  useUi.getState().openMenu(e.clientX, e.clientY, [
    { label: 'Add Folder…', run: () => void addSectionFolder(id) },
    { label: 'Rename…', run: () => void renameSection(id) },
    { label: 'Move Up', run: () => move(id, -1) },
    { label: 'Move Down', run: () => move(id, 1) },
    { separator: true },
    { label: 'Delete Section…', run: () => void deleteSection(id) }
  ]);
}

type Entry = { id: number; size: number };

/** "Add to Anime" / "Remove from Anime" menu rows for a show (with its episodes) or a single video. */
export function sectionEntries(target: { show: string; episodes: Entry[] } | { video: Entry & { path: string } }): MenuEntry[] {
  const [field, value, entries] = 'show' in target
    ? (['shows', target.show.toLowerCase(), target.episodes] as const)
    : (['files', target.video.path, [target.video]] as const);
  const anchors = entries.map(anchorOf);
  return getSettings().sections.map((s) => {
    const has = s[field].includes(value) || anchors.some((a) => s.anchors.includes(a));
    return {
      label: has ? `Remove from ${s.name}` : `Add to ${s.name}`,
      run: () => void (async () => {
        // A show's menu on one episode only knows that episode: fetch the rest so a renamed show is matched whole.
        const all = 'show' in target
          ? (await invoke('library:query', { kind: 'video', series: value })).items.map(anchorOf)
          : anchors;
        const drop = new Set([...anchors, ...all]);
        edit(s.id, (x) => ({
          [field]: has ? x[field].filter((v) => v !== value) : [...x[field].filter((v) => v !== value), value],
          anchors: has ? x.anchors.filter((a) => !drop.has(a)) : [...x.anchors.filter((a) => !drop.has(a)), ...drop]
        }));
        toast('success', has ? `Removed from ${s.name}` : `Added to ${s.name}`);
      })()
    };
  });
}

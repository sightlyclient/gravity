import { Clapperboard, FolderPlus, X } from 'lucide-react';
import { sectionMembers } from '@shared/sections';
import { invoke } from '../api';
import { PageHeader } from '../components/layout';
import { Button, EmptyState, IconButton, Spinner } from '../components/ui';
import { VideoGrids } from '../components/VideoGrids';
import { useLibraryQuery } from '../lib/hooks';
import { addSectionFolder, removeSectionFolder, showSectionMenu } from '../lib/sections';
import { useSettings } from '../state/settings';

export function SectionView({ id }: { id: string }) {
  const section = useSettings((s) => s.settings.sections.find((x) => x.id === id));
  const { data } = useLibraryQuery(async () => {
    const [videos, series] = await Promise.all([
      invoke('library:query', { kind: 'video', sort: 'title' }),
      invoke('library:series', { type: 'show' })
    ]);
    return { videos: videos.items, series: series.items };
  }, []);

  if (!section) return <EmptyState icon={Clapperboard} title="Section not found" message="This section was deleted." />;
  const members = data && sectionMembers(section, data.videos);
  const shows = data && members ? data.series.filter((s) => members.showKeys.has(s.key.toLowerCase())) : [];
  const count = shows.length + (members?.singles.length ?? 0);

  return (
    <>
      <PageHeader title={section.name} subtitle={data ? `${count.toLocaleString()} title${count === 1 ? '' : 's'}` : undefined}>
        <Button icon={FolderPlus} onClick={() => void addSectionFolder(id)}>Add Folder…</Button>
        <Button onClick={(e) => showSectionMenu(e, id)}>Edit</Button>
      </PageHeader>
      {section.folders.length > 0 && (
        <ul className="section-folders">
          {section.folders.map((f) => (
            <li key={f} className="pill">
              <span className="truncate" title={f}>{f}</span>
              <IconButton icon={X} size={12} label={`Stop using ${f}`} onClick={() => removeSectionFolder(id, f)} />
            </li>
          ))}
        </ul>
      )}
      {!data || !members ? (
        <div className="page-loading"><Spinner size={22} /></div>
      ) : count === 0 ? (
        <EmptyState icon={Clapperboard} title={`Nothing in ${section.name} yet`} message={`Add a folder and everything in it shows up here, including new downloads. Or right-click a show or movie and choose “Add to ${section.name}”.`}>
          <Button variant="primary" icon={FolderPlus} onClick={() => void addSectionFolder(id)}>Add Folder…</Button>
        </EmptyState>
      ) : (
        <VideoGrids series={shows} items={members.singles} />
      )}
    </>
  );
}

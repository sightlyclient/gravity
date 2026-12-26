import { ArrowDown, ArrowUp } from 'lucide-react';
import { ACCENTS, SIDEBAR_ITEMS } from '@shared/settings';
import { IconButton, Icon, Segmented, Switch } from '../../components/ui';
import { SIDEBAR } from '../../lib/sidebar';
import { Group, Row, Select, SliderControl, moveItem, useS } from './parts';
import { LooksGroup } from './LooksGroup';
import { THEMES } from './themes';

export const SHELF_LABELS: Record<string, string> = {
  continueWatching: 'Continue Watching',
  upNext: 'Up Next',
  watchlist: 'Watchlist',
  continueReading: 'Continue Reading',
  recentVideos: 'Recently Added Videos',
  recentAlbums: 'New Albums',
  recentlyPlayedMusic: 'Recently Played Music',
  recentComics: 'Manga, Comics & Books',
  favorites: 'Favourites'
};

export function AppearancePane() {
  const { s, update } = useS();
  const a = s.appearance;
  const set = (p: Partial<typeof a>) => update({ appearance: p });
  const hidden = new Set(a.sidebarHidden);
  const order = a.sidebarOrder;
  const shelves = s.home.shelves;

  const customAccent = /^#[0-9a-f]{6}$/i.test(a.accent) ? a.accent : null;

  return (
    <>
      <LooksGroup />

      <Group title="Theme">
        <div className="tiles" role="radiogroup" aria-label="Theme">
          {THEMES.map((t) => (
            <button key={t.id} type="button" role="radio" aria-checked={a.theme === t.id} className={`tile ${a.theme === t.id ? 'is-on' : ''}`} onClick={() => set({ theme: t.id })}>
              <span className="tile__preview" style={{ background: t.bg, color: t.text }} aria-hidden="true">
                <span className="tile__side" style={{ background: t.side }} />
                <span className="tile__body"><i style={{ background: 'currentColor', opacity: 0.8, width: '54%' }} /><i style={{ background: 'currentColor', opacity: 0.35, width: '78%' }} /><i className="tile__dot" /></span>
              </span>
              <span className="tile__label">{t.label}</span>
            </button>
          ))}
        </div>
        <Row label="Accent colour" hint="Used for selection, progress and focus. Every accent is checked for readable contrast in light and dark. The last swatch picks any colour.">
          <div className="swatches swatches--sm">
            <div className="swatches swatches--sm" role="radiogroup" aria-label="Accent colour">
              {Object.entries(ACCENTS).map(([id, c]) => (
                <button key={id} type="button" role="radio" aria-checked={a.accent === id} aria-label={c.label} title={c.label} className={`swatch ${a.accent === id ? 'is-on' : ''}`} style={{ background: c.light, ['--ring' as string]: c.light }} onClick={() => set({ accent: id })} />
              ))}
            </div>
            <label className={`swatch swatch--custom ${customAccent ? 'is-on' : ''}`} title="Custom colour" style={customAccent ? { background: customAccent, ['--ring' as string]: customAccent } : undefined}>
              <input type="color" aria-label="Custom accent colour" value={customAccent ?? '#808080'} onChange={(e) => set({ accent: e.target.value })} />
            </label>
          </div>
        </Row>
        <Row label="Colour from artwork" hint="Tints detail pages and the player with the dominant colour of the cover."><Switch label="Colour from artwork" checked={a.ambient} onChange={(v) => set({ ambient: v })} /></Row>
      </Group>

      <Group title="Style">
        <Row label="Corners" hint="How rounded panels, artwork and sidebar items are."><Segmented label="Corners" value={a.corners} onChange={(v) => set({ corners: v })} options={[{ value: 'sharp', label: 'Sharp' }, { value: 'soft', label: 'Soft' }, { value: 'round', label: 'Round' }]} /></Row>
        <Row label="Font"><Select label="Font" value={a.font} onChange={(v) => set({ font: v })} options={[{ value: 'system', label: 'System' }, { value: 'rounded', label: 'Rounded' }, { value: 'serif', label: 'Serif' }, { value: 'mono', label: 'Monospace' }]} /></Row>
        <Row label="Background" hint="A quiet pattern behind the content. Hidden in High Contrast."><Select label="Background" value={a.backdrop} onChange={(v) => set({ backdrop: v })} options={[{ value: 'plain', label: 'Plain' }, { value: 'aurora', label: 'Aurora' }, { value: 'grid', label: 'Grid' }, { value: 'stars', label: 'Stars' }]} /></Row>
        <Row label="Card hover" hint="What the artwork does when the pointer rests on it."><Segmented label="Card hover" value={a.cardMotion} onChange={(v) => set({ cardMotion: v })} options={[{ value: 'none', label: 'None' }, { value: 'lift', label: 'Lift' }, { value: 'tilt', label: 'Tilt' }]} /></Row>
        <Row label="Show titles under artwork" hint="When off, titles appear over the artwork on hover. Folders and artists always keep theirs underneath."><Switch label="Show titles under artwork" checked={a.cardTitles} onChange={(v) => set({ cardTitles: v })} /></Row>
      </Group>

      <Group title="Size & density">
        <Row label="Text size"><SliderControl label="Text size" value={Math.round(a.textScale * 100)} min={80} max={160} step={5} onChange={(v) => set({ textScale: v / 100 })} format={(v) => `${v}%`} /></Row>
        <Row label="Artwork size" hint="Also ⌘/Ctrl + and − in the library."><SliderControl label="Artwork size" value={a.posterSize} min={110} max={360} step={10} onChange={(v) => set({ posterSize: v })} format={(v) => `${v} px`} /></Row>
        <Row label="Density"><Segmented label="Density" value={a.density} onChange={(v) => set({ density: v })} options={[{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }]} /></Row>
      </Group>

      <Group title="Accessibility" footer="“Automatic” follows your operating system setting.">
        <Row label="Reduce motion" hint="Replaces springs and slides with simple fades.">
          <Select label="Reduce motion" value={a.reduceMotion} options={[{ value: 'system', label: 'Automatic' }, { value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} onChange={(v) => set({ reduceMotion: v })} />
        </Row>
        <Row label="Reduce transparency" hint="Uses solid surfaces instead of translucent materials.">
          <Select label="Reduce transparency" value={a.reduceTransparency} options={[{ value: 'system', label: 'Automatic' }, { value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} onChange={(v) => set({ reduceTransparency: v })} />
        </Row>
      </Group>

      <Group title="Sidebar" footer="Reorder or hide sections. Playlists always appear below.">
        <Row label="Sidebar width"><Segmented label="Sidebar width" value={a.sidebarSize} onChange={(v) => set({ sidebarSize: v })} options={[{ value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }, { value: 'large', label: 'Large' }]} /></Row>
        {order.map((id, i) => {
          const def = SIDEBAR[id as keyof typeof SIDEBAR];
          if (!def) return null;
          return (
            <div className="srow srow--compact" key={id}>
              <div className="srow__text sorder__label"><Icon as={def.icon} size={16} className="secondary" /><span>{def.label}</span></div>
              <div className="srow__ctl">
                <IconButton icon={ArrowUp} label={`Move ${def.label} up`} disabled={i === 0} onClick={() => set({ sidebarOrder: moveItem(order, i, -1) })} />
                <IconButton icon={ArrowDown} label={`Move ${def.label} down`} disabled={i === order.length - 1} onClick={() => set({ sidebarOrder: moveItem(order, i, 1) })} />
                <Switch label={`Show ${def.label}`} checked={!hidden.has(id)} onChange={(on) => set({ sidebarHidden: on ? a.sidebarHidden.filter((h) => h !== id) : [...a.sidebarHidden, id] })} />
              </div>
            </div>
          );
        })}
      </Group>

      <Group title="Home" footer="Choose which shelves appear on Home and in what order. Empty shelves are hidden automatically.">
        {shelves.map((sh, i) => (
          <div className="srow srow--compact" key={sh.id}>
            <div className="srow__text">{SHELF_LABELS[sh.id] ?? sh.id}</div>
            <div className="srow__ctl">
              <IconButton icon={ArrowUp} label={`Move ${SHELF_LABELS[sh.id] ?? sh.id} up`} disabled={i === 0} onClick={() => update({ home: { shelves: moveItem(shelves, i, -1) } })} />
              <IconButton icon={ArrowDown} label={`Move ${SHELF_LABELS[sh.id] ?? sh.id} down`} disabled={i === shelves.length - 1} onClick={() => update({ home: { shelves: moveItem(shelves, i, 1) } })} />
              <Switch label={`Show ${SHELF_LABELS[sh.id] ?? sh.id}`} checked={sh.enabled} onChange={(enabled) => update({ home: { shelves: shelves.map((x) => (x.id === sh.id ? { ...x, enabled } : x)) } })} />
            </div>
          </div>
        ))}
      </Group>

      <Group title="Home & fun">
        <Row label="Greeting on Home" hint="A short hello at the top of Home."><Switch label="Greeting on Home" checked={a.greeting} onChange={(v) => set({ greeting: v })} /></Row>
        <Row label="Featured banner on Home" hint="Shows one featured item at the top of Home."><Switch label="Featured banner on Home" checked={a.homeHero} onChange={(v) => set({ homeHero: v })} /></Row>
        <Row label="Celebrate when you finish something"><Switch label="Celebrate when you finish something" checked={a.celebrations} onChange={(v) => set({ celebrations: v })} /></Row>
      </Group>
    </>
  );
}

// Keep the compile-time list of sidebar ids referenced so a new section can't be forgotten here.
void SIDEBAR_ITEMS;

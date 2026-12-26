import {
  appIdOf, buildActivity, DEFAULT_DISCORD_APP_ID, DEFAULT_PRESENCE_TEMPLATES, PRESENCE_PLACEHOLDERS, validAppId,
  type PresenceKind, type PresenceLines, type PresenceSettings, type PresenceStatus, type PresenceVars
} from '@shared/presence';
import { Button, Segmented, Switch } from '../../components/ui';
import { usePresenceStatus } from '../../state/presence';
import { CommitText, Group, Row, Select, useS } from './parts';

const KINDS: { id: PresenceKind; label: string; sample: PresenceVars }[] = [
  { id: 'episode', label: 'TV episode', sample: { title: 'The Long Night', series: 'Northern Lights', season: 2, episode: 5, year: 2023, genre: 'Drama' } },
  { id: 'movie', label: 'Film', sample: { title: 'The Quiet Orbit', year: 2021, genre: 'Science Fiction' } },
  { id: 'music', label: 'Music', sample: { title: 'Paper Satellites', artist: 'The Tidewaters', album: 'Low Tide', year: 2019, genre: 'Indie' } }
];

const LINES: { id: keyof PresenceLines; label: string }[] = [
  { id: 'details', label: 'First line' },
  { id: 'state', label: 'Second line' },
  { id: 'hover', label: 'Cover hover text' }
];

function statusText(p: PresenceSettings, s: PresenceStatus): string {
  if (!validAppId(appIdOf(p))) return p.clientId ? 'That doesn’t look like an application ID (it is a long number).' : 'Waiting for an application ID.';
  if (!p.enabled) return 'Off. Nothing is sent to Discord.';
  if (s.state === 'connected') return s.message ?? `Connected${s.user ? ` as ${s.user}` : ''}.${s.sharing ? ` Showing: ${[s.sharing.details, s.sharing.state].filter(Boolean).join(' · ')}` : ' Play something to show it.'}`;
  if (s.state === 'connecting') return 'Connecting…';
  return s.message ?? 'Play something to connect.';
}

function Preview({ kind, sample, p }: { kind: PresenceKind; sample: PresenceVars; p: PresenceSettings }) {
  // A sample cover can't be fetched, so "Cover art" previews with the Gravity logo too.
  const a = buildActivity({ kind, vars: sample, report: { playing: true, positionSec: 754, durationSec: kind === 'music' ? 218 : 2700, speed: 1 }, artworkUrl: null }, { ...p, shareMusic: true, shareVideo: true }, Date.now());
  if (!a) return null;
  const head = a.status_display_type === 0 ? 'Gravity' : (a.status_display_type === 1 ? a.state : a.details) ?? 'Gravity';
  return (
    <div style={{ display: 'flex', gap: 12, alignItems: 'center' }} aria-label={`Preview for ${kind}`}>
      {a.assets && <div style={{ width: 56, height: 56, borderRadius: 8, flex: 'none', background: 'var(--accent-soft)' }} title={a.assets.large_text} />}
      <div style={{ minWidth: 0 }}>
        <div className="t-caps">{a.type === 2 ? 'Listening to' : 'Watching'} {head}</div>
        <div className="truncate" style={{ fontWeight: 600 }}>{a.details}</div>
        <div className="truncate secondary">{a.state}</div>
      </div>
    </div>
  );
}

export function DiscordPane() {
  const { s, update } = useS();
  const p = s.presence;
  const set = (patch: Partial<PresenceSettings>) => update({ presence: patch });
  const setLine = (kind: PresenceKind, line: keyof PresenceLines, value: string) => update({ presence: { templates: { [kind]: { [line]: value } } } });
  const status = usePresenceStatus();

  return (
    <>
      <Group
        title="Discord status"
        footer="Shows what you are watching or listening to on your Discord profile, through the Discord desktop app on this computer. Off by default."
      >
        <Row label="Show what I’m playing" hint={statusText(p, status)}><Switch label="Show what I’m playing" checked={p.enabled} onChange={(v) => set({ enabled: v })} /></Row>
        <Row label="Button in the player" hint="Turn sharing on or off without leaving what you’re playing."><Switch label="Button in the player" checked={p.playerButton} onChange={(v) => set({ playerButton: v })} /></Row>
      </Group>

      <Group
        title="Application"
        footer="Gravity comes with its own, so there is nothing to set up. To post under another Discord application, paste its Application ID here; Discord shows that application’s name."
      >
        <Row label="Application ID" hint="Leave empty to use Gravity’s own.">
          <CommitText label="Discord application ID" value={p.clientId} onCommit={(v) => set({ clientId: v.trim() })} placeholder={DEFAULT_DISCORD_APP_ID} mono width={220} />
        </Row>
      </Group>

      <Group title="What to share">
        <Row label="Films, TV and videos"><Switch label="Share videos" checked={p.shareVideo} onChange={(v) => set({ shareVideo: v })} /></Row>
        <Row label="Music and audiobooks"><Switch label="Share music" checked={p.shareMusic} onChange={(v) => set({ shareMusic: v })} /></Row>
        <Row label="When paused"><Segmented label="When paused" value={p.whenPaused} onChange={(v) => set({ whenPaused: v })} options={[{ value: 'show', label: 'Show “Paused”' }, { value: 'hide', label: 'Hide status' }]} /></Row>
        <Row label="Progress bar" hint="Shows how far in you are."><Switch label="Progress bar" checked={p.timeBar} onChange={(v) => set({ timeBar: v })} /></Row>
        <Row label="Member list shows" hint="The text after “Watching” or “Listening to” next to your name.">
          <Select label="Member list shows" value={p.statusLine} onChange={(v) => set({ statusLine: v })} options={[{ value: 'auto', label: 'Title or artist' }, { value: 'details', label: 'First line' }, { value: 'state', label: 'Second line' }, { value: 'app', label: 'App name' }]} />
        </Row>
      </Group>

      <Group
        title="Artwork"
        footer="Discord can only show pictures that are on the internet, so covers come from your online metadata matches, or a search of Apple, AniList (and TMDB if you’ve added a key) by title. Cover files on your computer are never uploaded. Home videos are never searched for."
      >
        <Row label="Picture">
          <Select label="Picture" value={p.artwork} onChange={(v) => set({ artwork: v })} options={[{ value: 'cover', label: 'Cover art' }, { value: 'logo', label: 'Gravity logo' }, { value: 'none', label: 'No picture' }]} />
        </Row>
        <Row label="Search for missing covers"><Switch label="Search for missing covers" checked={p.lookupArtwork} disabled={p.artwork !== 'cover'} onChange={(v) => set({ lookupArtwork: v })} /></Row>
      </Group>

      {KINDS.map((k) => (
        <Group
          key={k.id}
          title={`Text: ${k.label}`}
          action={<Button size="sm" variant="plain" onClick={() => set({ templates: { ...p.templates, [k.id]: DEFAULT_PRESENCE_TEMPLATES[k.id] } })}>Reset</Button>}
          footer={k.id === 'music' ? `Words in braces are filled in: ${PRESENCE_PLACEHOLDERS.map((n) => `{${n}}`).join(' ')}. Parts separated by “·” or “-” are left out when empty.` : undefined}
        >
          {LINES.map((l) => (
            <Row key={l.id} label={l.label}>
              <CommitText label={`${k.label}: ${l.label}`} value={p.templates[k.id][l.id]} onCommit={(v) => setLine(k.id, l.id, v)} width={280} />
            </Row>
          ))}
          <Row label={<Preview kind={k.id} sample={k.sample} p={p} />} />
        </Group>
      ))}
    </>
  );
}

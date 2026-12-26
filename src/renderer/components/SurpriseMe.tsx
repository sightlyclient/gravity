import { Dices, Film, Info, Music2, Play, Tv, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { pickRandom } from '@shared/fun';
import type { AlbumSummary, MediaItem, SeriesSummary } from '@shared/types';
import { invoke } from '../api';
import { openMedia } from '../lib/actions';
import type { ArtShape } from '../lib/art';
import { hotkeyCapture } from '../lib/hotkeys';
import { kindLabel, subtitleFor } from '../lib/media';
import { navigate, type Route } from '../state/router';
import { toast } from '../state/ui';
import { Artwork } from './Artwork';
import { Button, EmptyState, Icon, Segmented, Spinner } from './ui';
import '../styles/fun.css';

interface SurpriseState { open: boolean; show: () => void; close: () => void }
export const useSurprise = create<SurpriseState>((set) => ({
  open: false,
  show: () => set({ open: true }),
  close: () => set({ open: false })
}));

type Category = 'film' | 'show' | 'music';
const CATEGORIES: { value: Category; label: string; icon: LucideIcon }[] = [
  { value: 'film', label: 'Film', icon: Film },
  { value: 'show', label: 'Show', icon: Tv },
  { value: 'music', label: 'Music', icon: Music2 }
];
/** The order a first open looks in: it settles on the first kind that has anything. */
const ORDER: Category[] = ['film', 'show', 'music'];
const SHAPE: Record<Category, ArtShape> = { film: 'tall', show: 'wide', music: 'square' };
const NOTHING: Record<Category, string> = {
  film: 'Add a folder of films or clips and one will turn up here.',
  show: 'Add a folder of TV episodes and a show will turn up here.',
  music: 'Add a music folder and an album will turn up here.'
};
const REEL_STEPS = 16;
const REEL_MS = 1500;

/** Something the surprise can land on, with what the reel needs to show it. */
interface Card {
  title: string;
  subtitle: string;
  /** Media id whose artwork to show; null for a placeholder. */
  artId: number | null;
  artVersion: number;
  kind: 'video' | 'album';
  details: Route;
  play: () => Promise<void> | void;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const filmCard = (m: MediaItem): Card => ({
  title: m.title, subtitle: subtitleFor(m) || kindLabel(m), artId: m.hasArt ? m.id : null, artVersion: m.mtimeMs,
  kind: 'video', details: { name: 'media', id: m.id }, play: () => openMedia(m)
});
const showCard = (s: SeriesSummary): Card => ({
  title: s.title, subtitle: `${plural(s.episodeCount, 'episode')}${s.completedCount ? ` · ${s.completedCount} watched` : ''}`,
  artId: s.artMediaId, artVersion: 0, kind: 'video', details: { name: 'show', key: s.key }, play: () => playShow(s.key)
});
const albumCard = (a: AlbumSummary): Card => ({
  title: a.album, subtitle: `${a.artist} · ${plural(a.trackCount, 'track')}`, artId: a.artMediaId, artVersion: 0,
  kind: 'album', details: { name: 'album', key: a.key }, play: () => playAlbum(a.key)
});

/** Start a show at its first unwatched episode, with the whole show queued after it. */
async function playShow(key: string): Promise<void> {
  const base = { kind: 'video' as const, series: key, sort: 'episode' as const, limit: 1 };
  const first = (await invoke('library:query', { ...base, status: 'unwatched' })).items[0] ?? (await invoke('library:query', base)).items[0];
  if (!first) {
    toast('info', 'This show has no episodes yet');
    return;
  }
  const queue = (await invoke('library:query', { kind: 'video', series: key, sort: 'episode' })).items;
  openMedia(first, queue);
}

async function playAlbum(key: string): Promise<void> {
  const { items } = await invoke('library:query', { kind: 'audio', album: key, sort: 'track' });
  if (items[0]) openMedia(items[0], items);
  else toast('info', 'This album has no tracks yet');
}

interface Draw { pool: Card[]; pick: Card | null }

/** What a kind of surprise can offer, and one thing chosen from it at random. */
async function draw(cat: Category): Promise<Draw> {
  if (cat === 'film') {
    const films = (extra: { status?: 'unwatched' }) => invoke('library:query', { kind: 'video', excludeVclass: 'episode', ...extra, sort: 'random', limit: 14 });
    let { items } = await films({ status: 'unwatched' });
    if (items.length === 0) items = (await films({})).items;
    const pool = items.map(filmCard);
    return { pool, pick: pickRandom(pool) };
  }
  if (cat === 'show') {
    const pool = (await invoke('library:series', { type: 'show' })).items.map(showCard);
    return { pool, pick: pickRandom(pool) };
  }
  // The album list is capped at 500. A bigger library draws from a random position in the whole list instead.
  const { items, total } = await invoke('library:albums', { limit: 500 });
  const pool = items.map(albumCard);
  if (total <= items.length) return { pool, pick: pickRandom(pool) };
  const at = Math.floor(Math.random() * total);
  const album = at < items.length ? items[at]! : (await invoke('library:albums', { limit: 1, offset: at })).items[0];
  return { pool, pick: album ? albumCard(album) : null };
}

/** Artwork flicked past during a spin: random cards from the pool, ending on the pick. */
function reelFrames(pool: Card[], pick: Card): Card[] {
  return [...Array.from({ length: REEL_STEPS - 1 }, () => pickRandom(pool) ?? pick), pick];
}

/** Gaps between reel frames: quick at first, slowing to a stop, adding up to `total` ms. */
function reelGaps(steps: number, total: number): number[] {
  const raw = Array.from({ length: steps }, (_, k) => 1 + 6 * ((k + 1) / steps) ** 2);
  const sum = raw.reduce((a, b) => a + b, 0);
  return raw.map((g) => (g * total) / sum);
}

/** Show each frame in turn on a slowing schedule; the last one is the landing. Returns a cancel function. */
function runReel(frames: Card[], onFrame: (card: Card, landed: boolean) => void): () => void {
  const gaps = reelGaps(frames.length - 1, REEL_MS);
  let i = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const show = () => {
    onFrame(frames[i]!, i === frames.length - 1);
    if (i < gaps.length) timer = setTimeout(() => { i++; show(); }, gaps[i]);
  };
  show();
  return () => clearTimeout(timer);
}

interface Stage {
  status: 'loading' | 'spinning' | 'landed' | 'empty' | 'error';
  card: Card | null;
  /** Changes with every spin, so the artwork starts fresh each time. */
  spin: number;
  error?: string;
}

export function SurpriseMe() {
  const open = useSurprise((s) => s.open);
  return open ? <SurpriseDialog /> : null;
}

function SurpriseDialog() {
  const close = useSurprise((s) => s.close);
  const [cat, setCat] = useState<Category>('film');
  const [stage, setStage] = useState<Stage>({ status: 'loading', card: null, spin: 0 });
  const dialog = useRef<HTMLDivElement>(null);
  /** Bumped by every new request, so answers that arrive late are dropped. */
  const seq = useRef(0);
  const reel = useRef<() => void>(() => {});

  /** One spin: draw a pick, then flick through artwork and land on it. */
  const spin = async (c: Category, drawn?: Draw) => {
    const mine = ++seq.current;
    reel.current();
    setStage((s) => ({ status: 'spinning', card: s.card, spin: s.spin + 1 }));
    let d: Draw;
    try {
      d = drawn ?? (await draw(c));
    } catch (err) {
      if (mine === seq.current) setStage({ status: 'error', card: null, spin: 0, error: (err as Error).message });
      return;
    }
    if (mine !== seq.current) return;
    if (!d.pick) {
      setStage({ status: 'empty', card: null, spin: 0 });
      return;
    }
    const pick = d.pick;
    if (document.documentElement.dataset.reduceMotion === 'true') {
      setStage((s) => ({ status: 'landed', card: pick, spin: s.spin }));
      return;
    }
    reel.current = runReel(reelFrames(d.pool, pick), (card, landed) => {
      setStage((s) => ({ status: landed ? 'landed' : 'spinning', card, spin: s.spin }));
    });
  };

  const choose = (c: Category) => {
    if (c === cat) return;
    setCat(c);
    setStage({ status: 'loading', card: null, spin: 0 });
    void spin(c);
  };

  // Open on the first kind that has anything. A look that fails just moves on to the next kind.
  useEffect(() => {
    const mine = ++seq.current;
    void (async () => {
      let failure: string | null = null;
      for (const c of ORDER) {
        let d: Draw;
        try {
          d = await draw(c);
        } catch (err) {
          failure = (err as Error).message;
          continue;
        }
        if (mine !== seq.current) return;
        if (d.pick) {
          setCat(c);
          void spin(c, d);
          return;
        }
      }
      if (mine === seq.current) setStage(failure ? { status: 'error', card: null, spin: 0, error: failure } : { status: 'empty', card: null, spin: 0 });
    })();
    return () => { ++seq.current; reel.current(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Focus moves into the dialog and goes back where it was on close. Keys stay inside it: Escape closes, Tab wraps,
  // and the global hotkeys are paused the same way the first-run welcome pauses them.
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    hotkeyCapture.active = true;
    dialog.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      const root = dialog.current;
      if (e.key !== 'Tab' || !root) return;
      const buttons = [...root.querySelectorAll<HTMLElement>('button:not(:disabled)')];
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      const inside = root.contains(active);
      if (e.shiftKey && (!inside || active === first)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (!inside || active === last)) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('keydown', key, true);
      hotkeyCapture.active = false;
      reel.current();
      ++seq.current;
      prev?.focus?.();
    };
  }, [close]);

  const ready = stage.status === 'landed' ? stage.card : null;
  const busy = stage.status === 'loading' || stage.status === 'spinning';
  const shape = SHAPE[cat];

  const playNow = async () => {
    if (!ready) return;
    close();
    try {
      await ready.play();
    } catch (err) {
      toast('error', (err as Error).message);
    }
  };
  const details = () => {
    if (!ready) return;
    close();
    navigate(ready.details);
  };

  const body = stage.status === 'empty' ? (
    <EmptyState icon={Dices} title="Nothing here yet" message={NOTHING[cat]} />
  ) : stage.status === 'error' ? (
    <EmptyState icon={Dices} title="Couldn’t pick one just now" message={stage.error} />
  ) : stage.card ? (
    <>
      <div className={`surprise__art surprise__art--${shape} ${stage.status === 'landed' ? 'is-landed' : ''}`}>
        <Artwork key={stage.spin} mediaId={stage.card.artId} title={stage.card.title} kind={stage.card.kind} shape={shape} size={ready ? 'large' : 'thumb'} version={stage.card.artVersion} eager />
      </div>
      <div className="surprise__text">
        <p className="t-title-2 truncate">{stage.card.title}</p>
        <p className="secondary t-subhead truncate">{stage.card.subtitle}</p>
      </div>
    </>
  ) : (
    <Spinner size={22} />
  );

  return createPortal(
    <div className="sheet-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="sheet surprise" role="dialog" aria-modal="true" aria-labelledby="surprise-title" tabIndex={-1} ref={dialog}>
        <h2 id="surprise-title" className="t-title-3 surprise__heading"><Icon as={Dices} size={18} />Surprise Me</h2>
        <Segmented label="What to surprise you with" value={cat} options={CATEGORIES} onChange={choose} />
        <div className="surprise__stage">{body}</div>
        <div className="sheet__actions surprise__actions">
          <Button variant="primary" icon={Play} disabled={!ready} onClick={() => void playNow()}>Play</Button>
          <Button icon={Dices} disabled={busy} onClick={() => void spin(cat)}>Spin Again</Button>
          <Button icon={Info} disabled={!ready} onClick={details}>Details</Button>
          <Button variant="plain" onClick={close}>Close</Button>
        </div>
      </div>
    </div>,
    document.body
  );
}

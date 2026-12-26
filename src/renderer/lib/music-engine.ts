import { create } from 'zustand';
import type { MediaItem } from '@shared/types';
import { similarTracks, smartShuffle } from '@shared/music-mix';
import { invoke, quiet } from '../api';
import { artUrl, mediaUrl } from './art';
import { audioGraph, replayGainToLinear } from './audio-graph';
import { useSettings } from '../state/settings';
import { toast } from '../state/ui';
import { installMediaSession, setTransport } from './transport';
import { SLEEP_FADE_SEC, useSleepTimer, type SleepChoice } from './sleep-timer';
import { readSession, rebuildSession, serialiseSession, sessionIds, writeSession, type KeyValueStorage } from './music-session';

export type Repeat = 'off' | 'all' | 'one';
export type NowPlayingTab = 'art' | 'lyrics' | 'queue' | 'eq';

export interface MusicState {
  queue: MediaItem[];
  /** Queue in its original order, restored when shuffle is switched off. */
  original: MediaItem[];
  index: number;
  playing: boolean;
  loading: boolean;
  time: number;
  duration: number;
  shuffle: boolean;
  repeat: Repeat;
  history: MediaItem[];
  nowPlayingOpen: boolean;
  tab: NowPlayingTab;
  error: string | null;
  // actions
  playItems: (items: MediaItem[], index?: number, opts?: { shuffle?: boolean }) => void;
  playIndex: (i: number) => void;
  toggle: () => void;
  pause: () => void;
  resume: () => void;
  next: () => void;
  previous: () => void;
  seek: (t: number) => void;
  seekBy: (d: number) => void;
  stop: () => void;
  setShuffle: (on: boolean) => void;
  setRepeat: (r: Repeat) => void;
  cycleRepeat: () => void;
  playNext: (items: MediaItem[]) => void;
  addToQueue: (items: MediaItem[]) => void;
  removeAt: (i: number) => void;
  move: (from: number, to: number) => void;
  clearUpcoming: () => void;
  openNowPlaying: (tab?: NowPlayingTab) => void;
  closeNowPlaying: () => void;
  setTab: (t: NowPlayingTab) => void;
  setVolume: (v: number) => void;
  toggleMute: () => void;
  // ----- radio, sleep timer, favourites in the queue -----
  /** Queue = this song, then songs like it. Turns Autoplay on. */
  startRadio: (seed: MediaItem) => void;
  setAutoplay: (on: boolean) => void;
  setSleepTimer: (choice: SleepChoice) => void;
  /** Replace a song's stored details (after a favourite change) wherever the queue holds it. */
  updateItem: (item: MediaItem) => void;
}

const NATIVE_CODECS = new Set(['mp3', 'aac', 'flac', 'vorbis', 'opus', 'pcm', 'mp2', 'wav']);
const NATIVE_EXT = new Set(['mp3', 'flac', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'm4b', 'aac', 'mka']);

/** Chromium decodes these directly; everything else (ALAC, APE, WavPack, DSD, WMA…) is converted by ffmpeg. */
export function canPlayAudioDirect(m: MediaItem): boolean {
  if (!NATIVE_EXT.has(m.ext)) return false;
  if (m.acodec && !NATIVE_CODECS.has(m.acodec)) return false;
  return true;
}

const LONG_FORM_SEC = 20 * 60;
/** Autoplay adds this many songs at a time, and looks again once only this many are left to play. */
const RADIO_BATCH = 25;
const RADIO_LOW_WATER = 2;
/** The last few songs of the queue seed what comes next. */
const RADIO_SEEDS = 3;
/** While playing, the queue is saved at least this often. */
const SESSION_SAVE_MS = 5_000;

/** Long recordings (audiobooks, podcasts, DJ sets) resume where you left off. */
const resumeFor = (item: MediaItem, startAt: number): number =>
  startAt === 0 && item.durationSec > LONG_FORM_SEC && item.positionSec > 10 && !item.completed ? item.positionSec : startAt;

/** Where play picks up: the stored time, unless that song had finished. */
const resumePoint = (st: MusicState): number => (st.duration > 0 && st.time >= st.duration - 1 ? 0 : st.time);

const sameIds = (a: readonly MediaItem[], b: readonly MediaItem[]): boolean =>
  a.length === b.length && a.every((m, i) => m.id === b[i]!.id);

/** localStorage, when the page has it. */
const sessionStore = (): KeyValueStorage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

/**
 * Set once the saved queue has been read (or there was none). Until then nothing is written, so an
 * early change cannot erase the queue that is being restored.
 */
let sessionReady = false;

interface Slot {
  el: HTMLAudioElement;
  item: MediaItem | null;
  sid: string | null;
  offset: number;
  gain: GainNode | null;
  rg: number;
  ready: boolean;
  /** The load generation: bumped whenever the slot is released or reloaded, so a conversion still in flight knows it is stale. */
  generation: number;
  /** The element holds this slot's current song (false while a load converts, and after a release). */
  assigned: boolean;
  /** Seek to the start position once this slot's metadata loads; cleared when the slot is reloaded. */
  seekOnLoad?: () => void;
}

class MusicEngine {
  private slots: [Slot, Slot] | null = null;
  private cur = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private crossfading = false;
  /** The crossfade under way. Its outgoing slot is released when the timer runs out, or when the crossfade is cut short. */
  private xf: { outgoing: Slot; timer: ReturnType<typeof setTimeout> } | null = null;
  private tracker: ListenTracker | null = null;
  private lastSave = 0;
  private lastSessionSave = 0;
  private pausedFlush: ReturnType<typeof setTimeout> | null = null;
  private token = 0;
  /** A song is loaded for the current queue position. False after stop(), and after a restored queue until play. */
  private live = false;
  /** The current song was prepared by the sleep timer and waits, paused, for play. It must not start on its own. */
  private cued = false;
  /** Songs whose direct playback failed and whose ffmpeg fallback has run during the current start. Every fresh start clears it. */
  private fallbackTried = new Set<number>();
  /** Songs that failed one after another since playback last worked. A run of skips stops before it comes back to one of them. */
  private failedRun = new Set<number>();
  /** An autoplay lookup is in flight. */
  private radioBusy = false;
  /** Autoplay: playback ran out at this queue position and waits for similar songs. */
  private radioWanted: { index: number } | null = null;
  private sleepTimeout: ReturnType<typeof setTimeout> | null = null;
  private fadeTimeout: ReturnType<typeof setTimeout> | null = null;
  /** The slot whose gain the sleep fade changed, so the gain can be restored. */
  private fadeSlot: Slot | null = null;
  /** True after stop(): the queue is kept, but nothing counts as playing or paused. */
  stopped = false;

  private init(): [Slot, Slot] {
    if (this.slots) return this.slots;
    const mk = (): Slot => {
      const el = new Audio();
      el.preload = 'auto';
      el.setAttribute('playsinline', '');
      return { el, item: null, sid: null, offset: 0, gain: null, rg: 1, ready: false, generation: 0, assigned: false };
    };
    const slots: [Slot, Slot] = [mk(), mk()];
    for (const [i, s] of slots.entries()) {
      s.gain = audioGraph.attach(s.el);
      s.el.addEventListener('ended', () => this.onEnded(i));
      s.el.addEventListener('error', () => this.onError(i));
      s.el.addEventListener('playing', () => { if (i === this.cur) { this.stopped = false; useMusic.setState({ playing: true, loading: false }); } });
      s.el.addEventListener('pause', () => { if (i === this.cur && !s.el.ended && !this.crossfading) { useMusic.setState({ playing: false }); this.onPaused(); } });
      s.el.addEventListener('waiting', () => { if (i === this.cur) useMusic.setState({ loading: true }); });
      s.el.addEventListener('canplay', () => { if (i === this.cur) useMusic.setState({ loading: false }); });
      // Metadata counts only for the source this slot has been given: a stale source can still report its own.
      s.el.addEventListener('loadedmetadata', () => { if (s.assigned) s.ready = true; if (i === this.cur) this.syncDuration(); });
      s.el.addEventListener('timeupdate', () => { if (i === this.cur) this.syncTime(); });
    }
    this.slots = slots;
    installMediaSession();
    return slots;
  }

  private get slot(): Slot { return this.init()[this.cur]!; }
  private get other(): Slot { return this.init()[1 - this.cur]!; }

  /** Where the listener is. Before anything is loaded (a restored queue), the stored time. */
  get currentTime(): number {
    if (!this.live || !this.slots) return useMusic.getState().time;
    const s = this.slot;
    return s.offset + s.el.currentTime;
  }

  private syncTime(): void {
    const s = this.slot;
    useMusic.setState({ time: s.offset + s.el.currentTime });
  }

  private syncDuration(): void {
    const s = this.slot;
    const d = s.item?.durationSec || (Number.isFinite(s.el.duration) ? s.offset + s.el.duration : 0);
    useMusic.setState({ duration: d });
  }

  // ---- loading -------------------------------------------------------------

  /** Point the slot at the song. Resolves to false if a newer load or a release superseded this one while it converted. */
  private async load(slot: Slot, item: MediaItem, startAt: number): Promise<boolean> {
    this.release(slot);
    const generation = slot.generation;
    if (slot.seekOnLoad) { slot.el.removeEventListener('loadedmetadata', slot.seekOnLoad); slot.seekOnLoad = undefined; }
    slot.item = item;
    slot.ready = false;
    slot.assigned = false; // the element still holds the previous source until this load gives it its own
    slot.rg = replayGainToLinear(item.replayGain, useSettings.getState().settings.audio.replayGain);
    // Start at full level. This also clears any fade still scheduled on the slot (sleep timer, earlier crossfade).
    slot.gain?.gain.cancelScheduledValues(audioGraph.time);
    slot.gain?.gain.setValueAtTime(slot.rg, audioGraph.time);
    const forceConvert = this.fallbackTried.has(item.id);
    if (canPlayAudioDirect(item) && !forceConvert) {
      slot.offset = 0;
      slot.el.src = mediaUrl(item.id);
      slot.assigned = true;
      if (startAt > 0) {
        const seek = () => { slot.el.currentTime = startAt; slot.el.removeEventListener('loadedmetadata', seek); slot.seekOnLoad = undefined; };
        slot.seekOnLoad = seek;
        slot.el.addEventListener('loadedmetadata', seek);
      }
    } else {
      const s = await invoke('playback:open', { mediaId: item.id, mode: 'transcode', startSec: startAt, audioIndex: 0, maxHeight: 0, burnSubtitle: -1, reason: 'Format needs conversion' })
        .catch((err: unknown) => {
          if (generation === slot.generation) slot.item = null; // nothing is loaded for this song after all
          throw err;
        });
      // A newer load or a release has taken the slot meanwhile: close this session and change nothing else.
      if (generation !== slot.generation) { quiet(invoke('playback:close', s.sid)); return false; }
      slot.sid = s.sid;
      slot.offset = s.offsetSec;
      slot.el.src = s.url;
      slot.assigned = true;
    }
    slot.el.load();
    return true;
  }

  private release(slot: Slot): void {
    slot.generation++; // a conversion still in flight for this slot is now stale
    slot.assigned = false;
    if (slot.sid) quiet(invoke('playback:close', slot.sid));
    slot.sid = null;
    slot.offset = 0;
  }

  private preloadNext(): void {
    // A crossfade is still audible on the other slot; when it ends, the engine preloads again.
    if (this.crossfading || !this.live) return;
    this.topUpRadio();
    const st = useMusic.getState();
    const nextIdx = this.nextIndex(st);
    const o = this.other;
    if (nextIdx == null) {
      if (o.item) { o.el.pause(); this.release(o); o.item = null; }
      return;
    }
    const item = st.queue[nextIdx]!;
    if (o.item?.id === item.id) return;
    o.el.pause();
    void this.load(o, item, 0).catch((e) => console.warn('Preload failed', e));
  }

  private nextIndex(st: MusicState): number | null {
    if (st.queue.length === 0) return null;
    if (st.repeat === 'one') return st.index;
    if (st.index + 1 < st.queue.length) return st.index + 1;
    return st.repeat === 'all' ? 0 : null;
  }

  // ---- public ---------------------------------------------------------------

  /** Start a queue position: the user's choice, or the queue moving on by itself. Every song gets a fresh try. */
  startAt(index: number, startAt = 0): Promise<void> {
    this.fallbackTried.clear();
    this.failedRun.clear();
    return this.begin(index, startAt);
  }

  /** Load a queue position and play it. Failure handling retries through here, so the current start's bookkeeping is kept. */
  private async begin(index: number, startAt: number): Promise<void> {
    const st = useMusic.getState();
    const item = st.queue[index];
    if (!item) return;
    this.init();
    audioGraph.resume();
    const my = ++this.token;
    this.live = true;
    this.cued = false;
    this.radioWanted = null;
    if (useSleepTimer.getState().fading) this.cancelSleep(); // the listener has moved on
    this.abortTransition();
    this.flushTracker();
    this.crossfading = false;
    this.other.el.pause();
    const s = this.slot;
    s.el.pause();
    const resumeAt = resumeFor(item, startAt);
    useMusic.setState({ index, loading: true, error: null, time: resumeAt, duration: item.durationSec });
    try {
      const loaded = await this.load(s, item, resumeAt);
      if (!loaded || my !== this.token) return;
      await s.el.play();
      if (my !== this.token) return; // a newer start owns playback now
      this.failedRun.clear(); // playback works again, so a later failure begins a new run
      setTransport(musicTransport);
      this.startTimer();
      this.tracker = new ListenTracker(item, resumeAt);
      this.updateMediaSession(item);
      this.preloadNext();
      useMusic.setState((cur) => ({ history: [item, ...cur.history.filter((h) => h.id !== item.id)].slice(0, 100) }));
    } catch (err) {
      if (my !== this.token) return;
      const error = err instanceof Error ? err : new Error(String(err));
      // A pause or a reload cut the start short: that is not a failure.
      if (error.name === 'AbortError') return;
      this.handleFailure(item, error);
    }
  }

  private handleFailure(item: MediaItem, err: Error): void {
    if (!this.fallbackTried.has(item.id) && canPlayAudioDirect(item)) {
      // Direct playback failed (an unusual codec inside a normal container). Convert once; if that fails too, it is final.
      this.fallbackTried.add(item.id);
      const index = useMusic.getState().index;
      if (this.cued) void this.cue(index); // a song the sleep timer prepared is prepared again, never started
      else void this.begin(index, this.currentTime);
      return;
    }
    const message = err.name === 'NotSupportedError' || /supported/i.test(err.message) ? `“${item.title}” can’t be played on this system.` : `Couldn’t play “${item.title}”: ${err.message}`;
    useMusic.setState({ playing: false, loading: false, error: message });
    toast('error', message);
    this.failedRun.add(item.id);
    // A song the sleep timer prepared must not start on its own.
    if (this.cued) return;
    // Move on past the unplayable file, unless the queue has come back round to a song that already failed: then every song in it is unplayable.
    const st = useMusic.getState();
    const nxt = this.nextIndex(st);
    const nxtSong = nxt == null ? undefined : st.queue[nxt];
    if (nxt != null && nxt !== st.index && nxtSong && !this.failedRun.has(nxtSong.id)) {
      const my = this.token;
      setTimeout(() => { if (my === this.token) void this.begin(nxt, 0); }, 600);
    } else if (nxt == null && useSettings.getState().settings.audio.autoplay) this.waitForRadio();
  }

  private onError(i: number): void {
    if (i !== this.cur) return;
    const s = this.slot;
    if (!s.item || !s.el.src) return;
    this.handleFailure(s.item, new Error(s.el.error?.message || 'Playback error'));
  }

  private onEnded(i: number): void {
    if (i !== this.cur || this.crossfading) return;
    const st = useMusic.getState();
    const sleep = useSleepTimer.getState();
    if (sleep.choice === 'end' || sleep.fading) { this.stopAtSongEnd(); return; }
    if (st.repeat === 'one') { this.slot.el.currentTime = 0; void this.slot.el.play(); this.tracker?.restart(); return; }
    this.flushTracker(true);
    const nxt = this.nextIndex(st);
    if (nxt == null) {
      if (useSettings.getState().settings.audio.autoplay) { useMusic.setState({ playing: false }); this.waitForRadio(); return; }
      useMusic.setState({ playing: false, time: 0 });
      this.stopTimer();
      return;
    }
    void this.startAt(nxt);
  }

  toggle(): void {
    const st = useMusic.getState();
    if (st.queue.length === 0) return;
    if (!this.live) { void this.startAt(Math.max(0, st.index), resumePoint(st)); return; }
    if (this.slot.el.paused) this.resume(); else this.pause();
  }

  pause(): void {
    if (!this.slots) return;
    this.slot.el.pause();
  }

  resume(): void {
    const st = useMusic.getState();
    if (!this.live) {
      // Nothing is loaded yet (a restored queue): start the current song at the stored position.
      if (st.queue.length > 0) void this.startAt(Math.max(0, st.index), resumePoint(st));
      return;
    }
    if (!this.slots) return;
    // A song the sleep timer prepared is still converting: starting it goes through startAt, which waits for it.
    if (this.cued && !this.slot.ready) { void this.startAt(Math.max(0, st.index), resumePoint(st)); return; }
    // Autoplay is waiting at the end of the queue: look again, rather than replay the song that just ended.
    if (this.radioWanted && this.slot.el.ended) { this.topUpRadio(true); return; }
    audioGraph.resume();
    // Pressing play during a sleep fade means the listener wants to keep going.
    if (useSleepTimer.getState().fading) this.cancelSleep();
    this.cued = false;
    if (!this.tracker) {
      const item = st.queue[st.index];
      if (item) this.tracker = new ListenTracker(item, this.currentTime);
    }
    void this.slot.el.play().then(() => { this.startTimer(); if (this.pausedFlush) { clearTimeout(this.pausedFlush); this.pausedFlush = null; } }).catch(() => {});
  }

  /** Stop the music entirely (e.g. when a video starts). The queue stays, and play resumes from here. */
  stop(): void {
    this.cancelSleep();
    if (!this.slots) return;
    const at = this.currentTime;
    this.flushTracker(); // while still live, so the position is the slot's
    this.token++;
    this.live = false;
    this.cued = false;
    this.radioWanted = null;
    this.abortTransition();
    this.stopTimer();
    for (const s of this.slots) {
      s.el.pause();
      this.release(s);
      // Its converted stream is closed now, so the next play converts it again rather than reusing the slot.
      s.item = null;
      s.ready = false;
    }
    this.stopped = true;
    useMusic.setState({ playing: false, loading: false });
    this.persistSession(at);
  }

  next(): void {
    const st = useMusic.getState();
    if (st.queue.length === 0) return;
    const nxt = st.index + 1 < st.queue.length ? st.index + 1 : st.repeat === 'all' ? 0 : null;
    if (nxt == null) {
      if (useSettings.getState().settings.audio.autoplay) { this.waitForRadio(); return; }
      this.seek(0);
      this.pause();
      return;
    }
    void this.startAt(nxt);
  }

  previous(): void {
    const st = useMusic.getState();
    // Like every player: restart the track if it has been playing a few seconds.
    if (this.currentTime > 3 || st.index === 0) { this.seek(0); return; }
    void this.startAt(st.index - 1);
  }

  seek(t: number): void {
    if (!this.live || !this.slots) {
      // Nothing is loaded (a restored queue, or after stop): remember where play should start.
      const dur = useMusic.getState().duration || Infinity;
      useMusic.setState({ time: Math.max(0, Math.min(t, dur - 0.05)) });
      return;
    }
    // Seeking is the listener at work, as play is: a sleep fade is cancelled.
    if (useSleepTimer.getState().fading) this.cancelSleep();
    const s = this.slot;
    const dur = useMusic.getState().duration || Infinity;
    const target = Math.max(0, Math.min(t, dur - 0.05));
    const rel = target - s.offset;
    const buffered = s.el.buffered;
    let inBuffer = false;
    for (let i = 0; i < buffered.length; i++) if (rel >= buffered.start(i) - 0.01 && rel <= buffered.end(i) - 0.1) inBuffer = true;
    if (s.sid && !inBuffer) {
      // Converted streams can't seek arbitrarily: restart the conversion at the new position.
      const item = s.item!;
      const wasPlaying = !s.el.paused;
      void this.load(s, item, target).then((loaded) => {
        if (!loaded) return;
        if (wasPlaying) void s.el.play().then(() => this.startTimer()).catch(() => {});
        this.preloadNext();
      }).catch((err: unknown) => {
        console.warn('Could not reload the song at the new position', err);
        useMusic.setState({ loading: false });
      });
      useMusic.setState({ time: target, loading: true });
      return;
    }
    s.el.currentTime = rel;
    useMusic.setState({ time: target });
    this.updatePositionState();
  }

  // ---- queue and autoplay (radio) ------------------------------------------------

  /** The queue was edited: keep the next song ready, or start a song that autoplay was holding for. */
  onQueueChanged(): void {
    if (!this.live) return;
    if (this.startWantedIfReady()) return;
    this.preloadNext();
  }

  /** Autoplay was switched on or off (from anywhere). On: repeat is off. Either way, top up if needed. */
  autoplayChanged(on: boolean): void {
    if (on) { if (useMusic.getState().repeat !== 'off') useMusic.setState({ repeat: 'off' }); }
    else this.radioWanted = null;
    this.onQueueChanged();
  }

  /** Add songs like the last few queue items once the queue is running low. Duplicate lookups are not started. */
  private topUpRadio(force = false): void {
    if (this.radioBusy || !useSettings.getState().settings.audio.autoplay) return;
    const st = useMusic.getState();
    if (st.queue.length === 0 || st.index < 0) return;
    if (!force && st.queue.length - 1 - st.index > RADIO_LOW_WATER) return;
    const snapshot = st.queue;
    this.radioBusy = true;
    invoke('library:query', { kind: 'audio' }).then(
      ({ items }) => { this.radioBusy = false; this.applyRadio(snapshot, items); },
      (err) => {
        this.radioBusy = false;
        console.warn('Autoplay could not read the library', err);
        const wanted = this.radioWanted;
        this.radioWanted = null;
        if (wanted && wanted.index === useMusic.getState().index) this.endQueue();
      }
    );
  }

  private applyRadio(snapshot: MediaItem[], library: MediaItem[]): void {
    if (!useSettings.getState().settings.audio.autoplay) { this.radioWanted = null; return; }
    const st = useMusic.getState();
    if (!sameIds(st.queue, snapshot)) {
      // The queue was edited while the library was read, so these picks would be for a queue that no longer exists.
      if (!this.startWantedIfReady() && this.radioWanted) this.topUpRadio(true);
      return;
    }
    const exclude = new Set(snapshot.map((m) => m.id));
    const picks = similarTracks(snapshot.slice(-RADIO_SEEDS), library, { count: RADIO_BATCH, exclude });
    if (picks.length === 0) {
      const wanted = this.radioWanted;
      this.radioWanted = null;
      if (wanted && wanted.index === st.index) this.endQueue();
      return;
    }
    const queue = [...snapshot, ...picks];
    // The unshuffled order grows with the queue; with shuffle off the two are the same list.
    useMusic.setState({ queue, original: st.shuffle ? [...st.original, ...picks] : queue });
    if (this.startWantedIfReady()) return;
    if (this.live) this.preloadNext();
  }

  /** Playback ran out at the end of the queue (or Next was pressed there): wait for similar songs, then carry on. */
  private waitForRadio(): void {
    this.radioWanted = { index: useMusic.getState().index };
    this.topUpRadio(true);
  }

  /** Autoplay was waiting at the end of the queue: start the next song if one has arrived. */
  private startWantedIfReady(): boolean {
    const wanted = this.radioWanted;
    if (!wanted) return false;
    const st = useMusic.getState();
    if (st.index !== wanted.index) { this.radioWanted = null; return false; } // the listener has moved on
    if (st.index + 1 >= st.queue.length) return false;
    this.radioWanted = null;
    void this.startAt(st.index + 1);
    return true;
  }

  /** Nothing similar is left to add: playback stops at the end of the queue. */
  private endQueue(): void {
    this.pause();
    useMusic.setState({ playing: false });
  }

  // ---- sleep timer ---------------------------------------------------------------

  setSleep(choice: SleepChoice): void {
    this.cancelSleep();
    if (choice === 'off') return;
    useSleepTimer.getState().arm(choice);
    if (typeof choice === 'number') this.sleepTimeout = setTimeout(() => this.sleepDue(), choice * 60_000);
  }

  /** Clear the timer, and undo a fade in progress (restores the gain the fade changed). */
  private cancelSleep(): void {
    if (this.sleepTimeout) clearTimeout(this.sleepTimeout);
    if (this.fadeTimeout) clearTimeout(this.fadeTimeout);
    this.sleepTimeout = null;
    this.fadeTimeout = null;
    const s = this.fadeSlot;
    this.fadeSlot = null;
    if (s?.gain) {
      const t = audioGraph.time;
      s.gain.gain.cancelScheduledValues(t);
      s.gain.gain.setValueAtTime(s.rg, t);
    }
    useSleepTimer.getState().clear();
  }

  /** The timed sleep is due: fade the current song out, then pause. */
  private sleepDue(): void {
    this.sleepTimeout = null;
    if (!this.live || !this.slots || this.slot.el.paused) { this.cancelSleep(); return; } // nothing is playing
    const s = this.slot;
    this.fadeSlot = s;
    useSleepTimer.getState().setFading(true);
    if (s.gain) {
      const g = s.gain.gain;
      const t = audioGraph.time;
      g.cancelScheduledValues(t);
      g.setValueAtTime(s.rg, t);
      g.exponentialRampToValueAtTime(0.0001, t + SLEEP_FADE_SEC);
    }
    this.fadeTimeout = setTimeout(() => this.finishSleep(), SLEEP_FADE_SEC * 1000);
  }

  private finishSleep(): void {
    this.fadeTimeout = null;
    for (const s of this.slots ?? []) s.el.pause();
    useMusic.setState({ playing: false });
    this.cancelSleep(); // restores the gain, so the next play sounds normal
  }

  /** "End of current song": stop when the song ends, with the next one ready (paused) for play. */
  private stopAtSongEnd(): void {
    this.flushTracker(true);
    this.cancelSleep();
    this.stopTimer();
    const nxt = this.nextIndex(useMusic.getState());
    useMusic.setState({ playing: false });
    if (nxt == null) { useMusic.setState({ time: 0 }); return; }
    void this.cue(nxt);
  }

  /** Load a song without playing it. Play then starts it straight away. */
  private async cue(index: number): Promise<void> {
    const item = useMusic.getState().queue[index];
    if (!item) return;
    this.init();
    const my = ++this.token;
    this.live = true;
    this.cued = true;
    this.radioWanted = null;
    this.abortTransition();
    this.crossfading = false;
    this.other.el.pause();
    const s = this.slot;
    s.el.pause();
    const at = resumeFor(item, 0);
    useMusic.setState({ index, loading: true, error: null, time: at, duration: item.durationSec, playing: false });
    try {
      const loaded = await this.load(s, item, at);
      if (!loaded || my !== this.token) return;
      useMusic.setState({ loading: false });
      this.updateMediaSession(item);
      this.preloadNext();
    } catch (err) {
      if (my !== this.token) return;
      useMusic.setState({ loading: false });
      console.warn('Could not prepare the next song', err);
    }
  }

  // ---- queue persistence ---------------------------------------------------------

  /** Write the queue to storage. Without a position, the store's time is used (it always matches the index). */
  persistSession(position?: number): void {
    if (!sessionReady) return;
    this.lastSessionSave = Date.now();
    const st = useMusic.getState();
    writeSession(sessionStore(), serialiseSession({
      queue: st.queue, original: st.original, index: st.index, position: position ?? st.time, shuffle: st.shuffle, repeat: st.repeat
    }));
  }

  /** After a restore: the OS controls and media keys should show and control the restored song. */
  restored(): void {
    this.stopped = true; // nothing is playing or paused until play is pressed
    setTransport(musicTransport);
    const st = useMusic.getState();
    const item = st.queue[st.index];
    if (item) this.updateMediaSession(item);
  }

  // ---- timer: crossfade / gapless / progress saving -----------------------------

  private startTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 40);
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private tick(): void {
    if (!this.slots) return;
    const s = this.slot;
    const st = useMusic.getState();
    if (s.el.paused) return;
    this.tracker?.tick(s.el.playbackRate);
    const audio = useSettings.getState().settings.audio;
    const sleep = useSleepTimer.getState();
    const dur = st.duration;
    // A sleep timer that is ending playback must not hand over to the next song.
    const holdsNext = sleep.fading || sleep.choice === 'end';
    if (dur > 0 && !this.crossfading && !holdsNext) {
      const remaining = dur - (s.offset + s.el.currentTime);
      const xf = Math.max(0, Math.min(audio.crossfadeSec, dur / 2));
      const trigger = xf > 0 ? xf : audio.gapless ? 0.05 : -1;
      if (trigger >= 0 && remaining <= trigger + 0.04 && st.repeat !== 'one') this.beginTransition(xf);
    }
    // Long recordings remember their place.
    if (s.item && s.item.durationSec > LONG_FORM_SEC && Date.now() - this.lastSave > 10_000) {
      this.lastSave = Date.now();
      const pos = s.offset + s.el.currentTime;
      quiet(invoke('state:progress', { mediaId: s.item.id, positionSec: pos, progress: pos / s.item.durationSec }));
    }
    if (Date.now() - this.lastSessionSave > SESSION_SAVE_MS) this.persistSession(s.offset + s.el.currentTime);
  }

  private beginTransition(crossfadeSec: number): void {
    const st = useMusic.getState();
    const nxt = this.nextIndex(st);
    const incoming = this.other;
    if (nxt == null || !incoming.item || !incoming.ready || incoming.item.id !== st.queue[nxt]?.id) return;
    const item = incoming.item;
    const outgoing = this.slot;
    this.crossfading = true;
    const t = audioGraph.time;
    if (crossfadeSec > 0) {
      incoming.gain?.gain.cancelScheduledValues(t);
      incoming.gain?.gain.setValueAtTime(0.0001, t);
      incoming.gain?.gain.linearRampToValueAtTime(incoming.rg, t + crossfadeSec);
      outgoing.gain?.gain.cancelScheduledValues(t);
      outgoing.gain?.gain.setValueAtTime(outgoing.rg, t);
      outgoing.gain?.gain.linearRampToValueAtTime(0.0001, t + crossfadeSec);
    }
    void incoming.el.play().catch(() => {});
    this.flushTracker(true);
    this.cur = 1 - this.cur;
    useMusic.setState((cur) => ({ index: nxt, time: 0, duration: item.durationSec, history: [item, ...cur.history.filter((h) => h.id !== item.id)].slice(0, 100) }));
    this.tracker = new ListenTracker(item, 0);
    this.updateMediaSession(item);
    this.xf = { outgoing, timer: setTimeout(() => this.endCrossfade(), Math.max(80, crossfadeSec * 1000 + 60)) };
  }

  /** The crossfade ran its course: the outgoing song is released and the other slot preloads again. */
  private endCrossfade(): void {
    const xf = this.xf;
    if (!xf) return;
    this.xf = null;
    this.crossfading = false;
    this.finishOutgoing(xf.outgoing);
    this.preloadNext();
  }

  /** A crossfade cut short (a skip, a new queue): the outgoing song stops at once. */
  private abortTransition(): void {
    const xf = this.xf;
    if (!xf) return;
    this.xf = null;
    clearTimeout(xf.timer);
    this.crossfading = false;
    this.finishOutgoing(xf.outgoing);
  }

  private finishOutgoing(o: Slot): void {
    o.el.pause();
    this.release(o);
    o.item = null;
    o.gain?.gain.cancelScheduledValues(audioGraph.time);
    o.gain?.gain.setValueAtTime(o.rg, audioGraph.time);
  }

  // ---- listening history -------------------------------------------------------------

  private flushTracker(finished = false): void {
    const t = this.tracker;
    this.tracker = null;
    if (!t) return;
    const rec = t.finish(this.currentTime);
    if (rec) quiet(invoke('history:record', rec));
    if (finished && t.item.durationSec > LONG_FORM_SEC) quiet(invoke('state:progress', { mediaId: t.item.id, positionSec: 0, progress: 1, completed: true }));
  }

  private onPaused(): void {
    // Keep a pause-resume within a minute as one listening session.
    if (this.pausedFlush) clearTimeout(this.pausedFlush);
    this.pausedFlush = setTimeout(() => this.flushTracker(), 60_000);
    this.persistSession();
  }

  flushOnExit(): void {
    this.flushTracker();
    this.persistSession(this.currentTime);
  }

  // ---- OS integration -------------------------------------------------------------------

  private updateMediaSession(item: MediaItem): void {
    if (!('mediaSession' in navigator)) return;
    const art = item.hasArt ? [{ src: artUrl(item.id, 'large', item.mtimeMs), sizes: '1024x1024', type: 'image/jpeg' }] : [];
    navigator.mediaSession.metadata = new MediaMetadata({ title: item.title, artist: item.artist ?? item.albumArtist ?? '', album: item.album ?? '', artwork: art });
    this.updatePositionState();
  }

  private updatePositionState(): void {
    if (!('mediaSession' in navigator) || !this.slots) return;
    const d = useMusic.getState().duration;
    if (!d) return;
    try { navigator.mediaSession.setPositionState({ duration: d, playbackRate: this.slot.el.playbackRate, position: Math.min(d, this.currentTime) }); } catch { /* ignore */ }
  }
}

/** Measures how long a track was actually listened to (wall clock) and how much of it was covered. */
class ListenTracker {
  private startedAt = Date.now();
  private watched = 0;
  private last = performance.now();
  private from: number;
  constructor(readonly item: MediaItem, from: number) { this.from = from; }
  tick(rate: number): void {
    const now = performance.now();
    const dt = (now - this.last) / 1000;
    this.last = now;
    if (dt < 1) this.watched += dt; // ignore long gaps (background throttling, suspend)
    void rate;
  }
  restart(): void { this.startedAt = Date.now(); this.watched = 0; this.from = 0; this.last = performance.now(); }
  finish(at: number) {
    if (this.watched < 5) return null;
    return { mediaId: this.item.id, startedAt: this.startedAt, watchedSec: this.watched, mediaSec: this.watched, fromSec: this.from, toSec: at, speed: 1 };
  }
}

export const musicEngine = new MusicEngine();

const musicTransport = {
  toggle: () => musicEngine.toggle(),
  play: () => musicEngine.resume(),
  pause: () => musicEngine.pause(),
  next: () => musicEngine.next(),
  previous: () => musicEngine.previous(),
  seekTo: (t: number) => musicEngine.seek(t),
  seekBy: (d: number) => musicEngine.seek(musicEngine.currentTime + d),
  stop: () => musicEngine.stop()
};

export { musicTransport };

export const useMusic = create<MusicState>((set, get) => ({
  queue: [], original: [], index: -1, playing: false, loading: false, time: 0, duration: 0,
  shuffle: false, repeat: 'off', history: [], nowPlayingOpen: false, tab: 'art', error: null,

  playItems: (items, index = 0, opts) => {
    if (items.length === 0) return;
    const wantShuffle = opts?.shuffle ?? get().shuffle;
    const start = Math.max(0, Math.min(index, items.length - 1));
    const first = items[start]!;
    // Starting music always takes over from a playing video.
    void import('./video-engine').then((m) => m.videoEngine.pauseForOtherMedia());
    set({ original: items, queue: wantShuffle ? smartShuffle(items, { first }) : items, index: wantShuffle ? 0 : start, shuffle: wantShuffle });
    void musicEngine.startAt(get().index);
  },
  playIndex: (i) => void musicEngine.startAt(i),
  toggle: () => musicEngine.toggle(),
  pause: () => musicEngine.pause(),
  resume: () => musicEngine.resume(),
  next: () => musicEngine.next(),
  previous: () => musicEngine.previous(),
  seek: (t) => musicEngine.seek(t),
  seekBy: (d) => musicEngine.seek(musicEngine.currentTime + d),
  stop: () => musicEngine.stop(),

  setShuffle: (on) => {
    const { queue, original, index } = get();
    const current = queue[index];
    if (on) set({ shuffle: true, original: queue, queue: current ? smartShuffle(queue, { first: current }) : smartShuffle(queue), index: current ? 0 : index });
    else set({ shuffle: false, queue: original.length ? original : queue, index: Math.max(0, (original.length ? original : queue).findIndex((m) => m.id === current?.id)) });
    musicEngine.onQueueChanged();
  },
  setRepeat: (r) => {
    // Repeat and Autoplay both keep the music going, so choosing a repeat mode turns Autoplay off.
    if (r !== 'off' && useSettings.getState().settings.audio.autoplay) get().setAutoplay(false);
    set({ repeat: r });
    musicEngine.onQueueChanged();
  },
  cycleRepeat: () => get().setRepeat(({ off: 'all', all: 'one', one: 'off' } as const)[get().repeat]),

  playNext: (items) => {
    const { queue, original, index, shuffle } = get();
    if (queue.length === 0) { get().playItems(items, 0); return; }
    const q = [...queue];
    q.splice(index + 1, 0, ...items);
    // Unshuffled, the queue is its own original order. Shuffled, the songs also go after the current one in that order.
    let o = q;
    if (shuffle) {
      const cur = queue[index];
      o = [...original];
      const oi = o.findIndex((m) => m.id === cur?.id);
      o.splice(oi + 1, 0, ...items);
    }
    set({ queue: q, original: o });
    musicEngine.onQueueChanged();
  },
  addToQueue: (items) => {
    if (get().queue.length === 0) { get().playItems(items, 0); return; }
    set({ queue: [...get().queue, ...items], original: [...get().original, ...items] });
    musicEngine.onQueueChanged();
  },
  removeAt: (i) => {
    const { queue, original, index, shuffle } = get();
    if (i === index) return;
    const victim = queue[i];
    const q = queue.filter((_, k) => k !== i);
    // Shuffled, the unshuffled order loses the song too, so switching shuffle off doesn't bring it back.
    let o = q;
    if (shuffle) {
      o = [...original];
      const oi = victim ? o.findIndex((m) => m.id === victim.id) : -1;
      if (oi >= 0) o.splice(oi, 1);
    }
    set({ queue: q, original: o, index: i < index ? index - 1 : index });
    musicEngine.onQueueChanged();
  },
  move: (from, to) => {
    const { queue, original, index, shuffle } = get();
    if (from === to || from === index) return;
    const q = [...queue];
    const [m] = q.splice(from, 1);
    q.splice(to, 0, m!);
    const cur = queue[index]!;
    set({ queue: q, index: q.findIndex((x) => x === cur), original: shuffle ? original : q });
    musicEngine.onQueueChanged();
  },
  clearUpcoming: () => {
    const { queue, original, index, shuffle } = get();
    const kept = queue.slice(0, index + 1);
    const ids = new Set(kept.map((m) => m.id));
    set({ queue: kept, original: shuffle ? original.filter((m) => ids.has(m.id)) : kept });
    musicEngine.onQueueChanged();
  },

  openNowPlaying: (tab) => set({ nowPlayingOpen: true, ...(tab ? { tab } : {}) }),
  closeNowPlaying: () => set({ nowPlayingOpen: false }),
  setTab: (t) => set({ tab: t }),
  setVolume: (v) => useSettings.getState().update({ audio: { volume: Math.max(0, Math.min(1, v)), muted: false } }),
  toggleMute: () => useSettings.getState().update({ audio: { muted: !useSettings.getState().settings.audio.muted } }),

  startRadio: (seed) => {
    get().playItems([seed], 0);
    get().setAutoplay(true);
  },
  // The setting drives the rest (repeat off, top-ups): see autoplayChanged, called from initAudio.
  setAutoplay: (on) => useSettings.getState().update({ audio: { autoplay: on } }),
  setSleepTimer: (choice) => musicEngine.setSleep(choice),
  updateItem: (item) => {
    const swap = (list: MediaItem[]) => list.map((m) => (m.id === item.id ? item : m));
    set((s) => ({ queue: swap(s.queue), original: swap(s.original), history: swap(s.history) }));
  }
}));

/** Put the last queue back, paused, where it was left. Never starts playback, and never replaces a queue already started. */
async function restoreQueue(): Promise<void> {
  const saved = readSession(sessionStore());
  if (!saved) { sessionReady = true; return; }
  let items: MediaItem[];
  try {
    items = await invoke('library:get', sessionIds(saved));
  } catch (err) {
    console.warn('Could not restore the queue', err);
    sessionReady = true;
    return;
  }
  sessionReady = true;
  if (useMusic.getState().queue.length > 0) { musicEngine.persistSession(); return; }
  const restored = rebuildSession(saved, items);
  if (!restored) { writeSession(sessionStore(), null); return; }
  // Set before the queue appears, so nothing (Discord status) reads the restored song as paused playback.
  musicEngine.stopped = true;
  useMusic.setState({
    queue: restored.queue,
    original: restored.original,
    index: restored.index,
    time: restored.position,
    duration: restored.queue[restored.index]!.durationSec,
    shuffle: restored.shuffle,
    repeat: useSettings.getState().settings.audio.autoplay ? 'off' : restored.repeat,
    playing: false,
    loading: false
  });
  musicEngine.restored();
}

/** Keep the audio graph in sync with settings, save the queue as it changes, and bring the last queue back paused. */
export function initAudio(): void {
  audioGraph.apply(useSettings.getState().settings.audio);
  useSettings.subscribe((s, prev) => {
    if (s.settings.audio !== prev.settings.audio) audioGraph.apply(s.settings.audio);
    if (s.settings.audio.autoplay !== prev.settings.audio.autoplay) musicEngine.autoplayChanged(s.settings.audio.autoplay);
  });
  window.addEventListener('pagehide', () => musicEngine.flushOnExit());
  useMusic.subscribe((s, prev) => {
    if (s.queue !== prev.queue || s.original !== prev.original || s.index !== prev.index || s.shuffle !== prev.shuffle || s.repeat !== prev.repeat) musicEngine.persistSession();
  });
  void restoreQueue();
}

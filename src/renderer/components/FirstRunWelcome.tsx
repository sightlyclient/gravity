import { Captions, ExternalLink, FolderPlus, Globe, Keyboard, Lock, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { comboLabel } from '@shared/hotkeys';
import { welcomeDecision } from '@shared/welcome';
import { invoke, isMac } from '../api';
import { hotkeyCapture } from '../lib/hotkeys';
import { useIntro } from '../state/intro';
import { useLibrary } from '../state/library';
import { useSettings } from '../state/settings';
import { addFolderFlow } from '../views/Home';
import { CommitText } from '../views/settings/parts';
import { Button, Spinner, Switch } from './ui';
import '../styles/first-run.css';

/**
 * The first-run intro: add folders, then optionally turn on online details and subtitles with your own free keys.
 * Shown once to an empty library, and again whenever Settings asks for it.
 */
export function FirstRunWelcome() {
  const done = useSettings((s) => s.settings.welcome.done);
  const rootsLoaded = useLibrary((s) => s.rootsLoaded);
  const rootCount = useLibrary((s) => s.roots.length);
  const requested = useIntro((s) => s.requested);
  const decision = welcomeDecision(done, rootsLoaded, rootCount);
  // Once open it stays open: adding the first folder must not close it before the other steps.
  const [open, setOpen] = useState(false);
  // Untouched, it still steps aside when folders arrive by another route (a file opened from the system, a drop).
  const used = useRef(false);
  const finish = () => {
    setOpen(false);
    useIntro.setState({ requested: false });
    void useSettings.getState().update({ welcome: { done: true } });
  };

  useEffect(() => {
    if (decision === 'show') setOpen(true);
    else if (decision === 'mark-done' && !used.current) finish();
  }, [decision]); // eslint-disable-line react-hooks/exhaustive-deps

  return (open && !done) || requested ? <Welcome onDone={finish} onUse={() => { used.current = true; }} /> : null;
}

const STEPS = 3;

function Welcome({ onDone, onUse }: { onDone: () => void; onUse: () => void }) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    hotkeyCapture.active = true;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onDone(); } };
    document.addEventListener('keydown', onKey, true);
    return () => { hotkeyCapture.active = false; document.removeEventListener('keydown', onKey, true); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const last = step === STEPS - 1;
  return createPortal(
    <div className="firstrun-backdrop">
      <div className="firstrun" onPointerDownCapture={onUse} onKeyDownCapture={onUse} role="dialog" aria-modal="true" aria-labelledby="firstrun-title">
        {step === 0 && <FoldersStep />}
        {step === 1 && <DetailsStep />}
        {step === 2 && <SubtitlesStep />}
        <div className="firstrun__actions">
          <Button variant="primary" size="lg" onClick={() => (last ? onDone() : setStep(step + 1))}>{last ? 'Finish' : 'Continue'}</Button>
          <div className="firstrun__nav">
            {step > 0 && <Button variant="plain" onClick={() => setStep(step - 1)}>Back</Button>}
            {!last && <Button variant="plain" onClick={onDone}>Skip setup</Button>}
          </div>
          <span className="secondary firstrun__step">Step {step + 1} of {STEPS}</span>
        </div>
      </div>
    </div>,
    document.body
  );
}

function Header({ icon: Icon, title, lead }: { icon: typeof Sparkles; title: string; lead: string }) {
  return (
    <>
      <div className="firstrun__orb" aria-hidden="true"><Icon size={28} strokeWidth={1.6} /></div>
      <h1 id="firstrun-title" className="t-title-1">{title}</h1>
      <p className="firstrun__lead secondary">{lead}</p>
    </>
  );
}

function FoldersStep() {
  const count = useLibrary((s) => s.roots.length);
  return (
    <>
      <Header icon={Sparkles} title="Welcome to Gravity" lead="Your movies, shows, music, comics and books, read in place from the folders you choose." />
      <ul className="firstrun__points">
        <li><FolderPlus size={18} /><div><strong>Add your folders</strong><span>Gravity scans them now and keeps up as files change. You can also drop a folder on the window at any time.</span></div></li>
        <li><Keyboard size={18} /><div><strong>Press <kbd className="kbd">{comboLabel('mod+k', isMac)}</kbd> for everything</strong><span>Jump to any page, run a command or search your library from one box.</span></div></li>
        <li><Lock size={18} /><div><strong>Your files stay on this computer</strong><span>Nothing is uploaded, and no lookups go out unless you turn them on.</span></div></li>
      </ul>
      <div className="firstrun__add">
        <Button icon={FolderPlus} autoFocus onClick={() => void addFolderFlow()}>Add Library Folder…</Button>
        {count > 0 && <span className="secondary">{count} folder{count === 1 ? '' : 's'} added</span>}
      </div>
    </>
  );
}

function KeyLink({ link, children }: { link: 'tmdbKey' | 'openSubtitlesKey'; children: string }) {
  return <button type="button" className="firstrun__link" onClick={() => void invoke('app:openLink', link)}>{children} <ExternalLink size={12} /></button>;
}

function DetailsStep() {
  const m = useSettings((s) => s.settings.metadata);
  const update = useSettings((s) => s.update);
  const [check, setCheck] = useState<'idle' | 'busy' | string>('idle');
  const save = async (value: string) => {
    const tmdbKey = value.trim();
    await update({ metadata: { tmdbKey } });
    if (!tmdbKey) return setCheck('idle');
    setCheck('busy');
    try { setCheck((await invoke('meta:checkKey', tmdbKey)) ? 'Key accepted.' : 'TMDB did not accept that key. Check you copied all of it.'); }
    catch (err) { setCheck((err as Error).message); }
  };
  return (
    <>
      <Header icon={Globe} title="Posters and details" lead="Optional. Gravity can look up artwork, summaries and episode names for what you have." />
      <div className="firstrun__form">
        <label className="firstrun__row">
          <span><strong>Look up details online</strong><small>Sends show, movie and album names to the providers. Never your files.</small></span>
          <Switch label="Look up details online" checked={m.enabled} onChange={(enabled) => update({ metadata: { enabled } })} />
        </label>
        <label className="firstrun__row">
          <span><strong>Match new items automatically</strong><small>Only confident matches. You can fix any of them later.</small></span>
          <Switch label="Match new items automatically" checked={m.enabled && m.autoMatch} disabled={!m.enabled} onChange={(autoMatch) => update({ metadata: { autoMatch } })} />
        </label>
        <div className="firstrun__key">
          <strong>TMDB key (free)</strong>
          <small>Best for TV seasons, episode names and pictures. Make a free account, open <KeyLink link="tmdbKey">API settings</KeyLink> and copy the API key. Without one, anime still matches through AniList.</small>
          <CommitText label="TMDB API key" value={m.tmdbKey} placeholder="Paste your key" mono width="100%" onCommit={(v) => void save(v)} />
          {check !== 'idle' && <small role="status">{check === 'busy' ? <Spinner size={12} /> : check}</small>}
        </div>
      </div>
    </>
  );
}

function SubtitlesStep() {
  const m = useSettings((s) => s.settings.metadata);
  const update = useSettings((s) => s.update);
  return (
    <>
      <Header icon={Captions} title="Subtitles" lead="Optional. Search OpenSubtitles from the player." />
      <div className="firstrun__form">
        <label className="firstrun__row">
          <span><strong>Find subtitles online</strong><small>Only when you search from the player.</small></span>
          <Switch label="Find subtitles online" checked={m.openSubtitles} onChange={(openSubtitles) => update({ metadata: { openSubtitles } })} />
        </label>
        <div className="firstrun__key">
          <strong>OpenSubtitles key (free)</strong>
          <small>Sign in, open <KeyLink link="openSubtitlesKey">API consumers</KeyLink>, create one and copy its key. Downloading may also ask for your login, under Settings → Metadata.</small>
          <CommitText label="OpenSubtitles API key" value={m.openSubtitlesKey} placeholder="Paste your key" mono width="100%" onCommit={(v) => void update({ metadata: { openSubtitlesKey: v.trim() } })} />
        </div>
      </div>
    </>
  );
}

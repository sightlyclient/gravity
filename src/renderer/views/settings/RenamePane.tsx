import { RefreshCw, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_RULES, RENAME_PRESETS, type RenameBatchInfo, type RenameCase, type RenamePlan, type RenameRequest, type RenameResult, type RenameRules, type RenameSort } from '@shared/rename';
import { invoke } from '../../api';
import { Button, Icon, IconButton, Spinner, Switch } from '../../components/ui';
import { useLibrary } from '../../state/library';
import { toast, useUi } from '../../state/ui';
import '../../styles/rename.css';
import { Group, Row, Select } from './parts';
import { HistoryRow, PreviewRow, RENDER_CAP, TokenChips, checkRules, plural, splitRel } from './RenameParts';

const CASE_OPTIONS: { value: RenameCase; label: string }[] = [
  { value: 'keep', label: 'Keep as it is' },
  { value: 'lower', label: 'lowercase' },
  { value: 'upper', label: 'UPPERCASE' },
  { value: 'title', label: 'Title Case' }
];

const SORT_OPTIONS: { value: RenameSort; label: string }[] = [
  { value: 'name', label: 'Name' },
  { value: 'episode', label: 'Season and episode' },
  { value: 'modified', label: 'Date modified' },
  { value: 'size', label: 'File size' },
  { value: 'duration', label: 'Duration' }
];

const PATTERN_HELP = 'Click a token to insert it. Text in <angle brackets> is left out when a token inside it has no value: {title}< ({year})> gives “Heat (1995)”, or just “Heat” when there is no year. Put a colon and a width after a number token to pad it with zeros: {n:3} gives 001.';

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Kept at module level so a carefully built pattern survives a trip to another Settings pane. */
interface Draft { rootId: number | null; dir: string; recursive: boolean; rules: RenameRules; exclude: string[]; onlyChanges: boolean }
const draft: { current: Draft } = {
  current: { rootId: null, dir: '', recursive: false, rules: DEFAULT_RULES, exclude: [], onlyChanges: true }
};

/** A preview together with the request that produced it. `key` identifies that request. */
interface Planned { key: string; request: RenameRequest; plan: RenamePlan }

function summarise(c: RenamePlan['counts']): string {
  return [
    c.rename > 0 ? `${c.rename.toLocaleString()} to rename` : 'Nothing to rename',
    c.same > 0 ? `${c.same.toLocaleString()} already named` : '',
    c.conflict > 0 ? plural(c.conflict, 'conflict') : '',
    c.invalid > 0 ? `${c.invalid.toLocaleString()} can’t be renamed` : '',
    c.excluded > 0 ? `${c.excluded.toLocaleString()} unticked` : ''
  ].filter(Boolean).join(' · ');
}

export function RenamePane() {
  const saved = draft.current;
  const uid = useId();
  const dom = (s: string) => `${uid}-${s}`;
  const roots = useLibrary((s) => s.roots).filter((r) => r.enabled && r.online);

  const [pickedRoot, setPickedRoot] = useState<number | null>(saved.rootId);
  const [dir, setDir] = useState(saved.dir);
  const [recursive, setRecursive] = useState(saved.recursive);
  const [rules, setRules] = useState<RenameRules>(saved.rules);
  const [exclude, setExclude] = useState<string[]>(saved.exclude);
  const [onlyChanges, setOnlyChanges] = useState(saved.onlyChanges);
  const [folders, setFolders] = useState<string[]>([]);
  const [foldersBusy, setFoldersBusy] = useState(false);
  const [plan, setPlan] = useState<Planned | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState<'apply' | 'undo' | null>(null);
  const [applied, setApplied] = useState<RenameResult | null>(null);
  const [history, setHistory] = useState<RenameBatchInfo[]>([]);
  const templateRef = useRef<HTMLInputElement>(null);
  const caretAt = useRef<number | null>(null);
  const lastError = useRef<string | null>(null);
  const dirRef = useRef(dir);
  dirRef.current = dir;

  const id = roots.some((r) => r.id === pickedRoot) ? pickedRoot : (roots[0]?.id ?? null);
  const rootName = roots.find((r) => r.id === id)?.name ?? '';
  const errors = useMemo(() => checkRules(rules), [rules]);
  const blocked = Object.keys(errors).length > 0;
  const request = useMemo<RenameRequest | null>(
    () => (id == null ? null : { rootId: id, dir, recursive, rules, exclude }),
    [id, dir, recursive, rules, exclude]
  );
  const key = useMemo(() => (request ? JSON.stringify(request) : ''), [request]);
  const excluded = useMemo(() => new Set(exclude), [exclude]);

  // The preview on screen may be older than the settings; `current` is set only when it matches them.
  const shown = plan?.plan ?? null;
  const current = plan !== null && plan.key === key && !blocked ? plan : null;
  const pending = request !== null && !blocked && planError === null && (planning || current === null);
  const toRename = current?.plan.counts.rename ?? 0;
  const canRename = current !== null && toRename > 0 && busy === null;
  const renameLabel = current === null ? 'Rename files' : toRename > 0 ? `Rename ${plural(toRename, 'file')}` : 'Nothing to rename';
  const filtered = shown === null ? [] : onlyChanges ? shown.entries.filter((e) => e.status !== 'same') : shown.entries;
  const visible = filtered.slice(0, RENDER_CAP);
  const hidden = filtered.length - visible.length;
  const example = current?.plan.entries.find((e) => e.status === 'rename');
  const folderList = dir !== '' && !folders.includes(dir) ? [dir, ...folders] : folders;
  const dirOptions = [{ value: '', label: 'Whole folder' }, ...folderList.map((f) => ({ value: f, label: f }))];
  const presetOn = (p: (typeof RENAME_PRESETS)[number]) =>
    rules.template === p.rules.template && (p.rules.sort === undefined || p.rules.sort === rules.sort);

  let statusLine: string;
  if (request === null) statusLine = 'Choose a library folder to see the new names.';
  else if (blocked) statusLine = 'Fix the highlighted settings to see the new names.';
  else if (planError !== null) statusLine = 'Preview unavailable.';
  else if (shown === null) statusLine = 'Working out the new names…';
  else if (current === null) statusLine = `${summarise(shown.counts)} · updating…`;
  else statusLine = summarise(shown.counts);

  useEffect(() => {
    draft.current = { rootId: pickedRoot, dir, recursive, rules, exclude, onlyChanges };
  }, [pickedRoot, dir, recursive, rules, exclude, onlyChanges]);

  // Subfolders are read when the library folder changes, not on every library update: a scan can fire many.
  useEffect(() => {
    if (id == null) { setFolders([]); return; }
    let live = true;
    setFoldersBusy(true);
    invoke('rename:folders', id)
      .then((list) => {
        if (!live) return;
        const next = list.filter((f) => f !== '').sort(byName.compare);
        setFolders(next);
        // The subfolder was removed or renamed on disk: fall back to the whole folder.
        if (dirRef.current !== '' && !next.includes(dirRef.current)) {
          setDir('');
          setExclude([]);
          setPlan(null);
        }
      })
      .catch((err: Error) => { if (live) toast('error', `Couldn’t list the subfolders: ${err.message}`); })
      .finally(() => { if (live) setFoldersBusy(false); });
    return () => { live = false; setFoldersBusy(false); };
  }, [id]);

  const loadHistory = () => {
    invoke('rename:history')
      .then(setHistory)
      .catch((err: Error) => toast('error', `Couldn’t load recent renames: ${err.message}`));
  };
  useEffect(() => { loadHistory(); }, []);

  // Live preview: wait for the user to pause, then plan. A response for an older request is dropped
  // because the cleanup marks it as not live before it can land.
  useEffect(() => {
    if (request === null || blocked) return;
    let live = true;
    setPlanError(null);
    const timer = window.setTimeout(() => {
      setPlanning(true);
      invoke('rename:plan', request)
        .then((p) => {
          if (!live) return;
          setPlan({ key, request, plan: p });
          lastError.current = null;
        })
        .catch((err: Error) => {
          if (!live) return;
          setPlanError(err.message);
          if (lastError.current !== err.message) toast('error', err.message);
          lastError.current = err.message;
        })
        .finally(() => { if (live) setPlanning(false); });
    }, 300);
    return () => {
      live = false;
      window.clearTimeout(timer);
      setPlanning(false);
    };
  }, [request, key, blocked, tick]);

  // After a token is inserted, put the caret straight after it.
  useLayoutEffect(() => {
    const el = templateRef.current;
    if (el && caretAt.current !== null) {
      el.focus();
      el.setSelectionRange(caretAt.current, caretAt.current);
      caretAt.current = null;
    }
  }, [rules.template]);

  const patch = (p: Partial<RenameRules>) => setRules((r) => ({ ...r, ...p }));

  const insertToken = (token: string, optional: boolean) => {
    const el = templateRef.current;
    const text = rules.template;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const selected = text.slice(start, end);
    const middle = optional ? `<${selected}>` : token;
    caretAt.current = optional && selected === '' ? start + 1 : start + middle.length;
    patch({ template: text.slice(0, start) + middle + text.slice(end) });
  };

  const pickRoot = (v: number) => { setPickedRoot(v); setDir(''); setExclude([]); setPlan(null); };
  const pickDir = (v: string) => { setDir(v); setExclude([]); setPlan(null); };
  const refresh = () => { setPlan(null); setTick((t) => t + 1); };
  const refreshLibrary = () => useLibrary.setState((x) => ({ revision: x.revision + 1 }));
  const toggleFile = (from: string) =>
    setExclude((ex) => (ex.includes(from) ? ex.filter((x) => x !== from) : [...ex, from]));
  const tickAll = () => setExclude([]);
  const untickAll = () => {
    const names = (shown?.entries ?? []).filter((e) => e.status === 'rename' || e.status === 'excluded').map((e) => e.from);
    setExclude((ex) => [...new Set([...ex, ...names])]);
  };

  const undo = async (batchId: string) => {
    setBusy('undo');
    setApplied(null);
    try {
      const r = await invoke('rename:undo', batchId);
      if (r.ok) toast('success', `Put back ${plural(r.renamed, 'file')} under the old names`);
      else toast('error', r.errors[0] ?? 'Some files could not be put back. Check the folder.');
    } catch (err) {
      toast('error', (err as Error).message);
    }
    setBusy(null);
    refreshLibrary();
    loadHistory();
    refresh();
  };

  const rename = async () => {
    if (current === null) return;
    // Apply exactly what was previewed: its request and its signature.
    const asked = current.request;
    const previewed = current.plan;
    const n = previewed.counts.rename;
    const where = asked.dir ? `${rootName}/${asked.dir}` : rootName;
    const ok = await useUi.getState().confirm({
      title: `Rename ${plural(n, 'file')}?`,
      message: `Gravity renames the files in ${where}${asked.recursive ? ', including subfolders,' : ''} to the names in the preview. Subtitles, artwork and other linked files are renamed with them. Nothing is overwritten or deleted, files whose new name is already taken are left alone, and the whole batch can be undone from Recent renames.`,
      confirmLabel: `Rename ${plural(n, 'file')}`
    });
    if (!ok) return;
    setBusy('apply');
    setApplied(null);
    try {
      const r = await invoke('rename:apply', asked, previewed.signature);
      setApplied(r);
      if (r.ok) {
        const batch = r.batchId;
        toast('success', `Renamed ${plural(r.renamed, 'file')}`, batch ? { label: 'Undo', run: () => void undo(batch) } : undefined);
      } else {
        toast('error', r.errors[0] ?? 'Some files could not be renamed.');
      }
    } catch (err) {
      toast('error', (err as Error).message);
    }
    setBusy(null);
    refreshLibrary();
    loadHistory();
    refresh();
  };

  const planNotice = planError !== null ? (
    <div className="rn-notice" role="alert">
      <Icon as={TriangleAlert} size={16} />
      <div>
        <p className="rn-notice__title">The preview could not be built.</p>
        <p>{planError}</p>
      </div>
      <Button size="sm" onClick={refresh}>Try Again</Button>
    </div>
  ) : null;

  const applyNotice = applied !== null && !applied.ok ? (
    <div className="rn-notice" role="alert">
      <Icon as={TriangleAlert} size={16} />
      <div>
        <p className="rn-notice__title">
          {applied.rolledBack
            ? 'Some files could not be renamed.'
            : applied.renamed > 0 ? `${plural(applied.renamed, 'file')} renamed before the problem.` : 'Nothing was renamed.'}
        </p>
        {applied.rolledBack && <p>Every file was put back under its old name.</p>}
        {!applied.rolledBack && applied.renamed > 0 && applied.batchId && <p>Undo them from Recent renames.</p>}
        {applied.errors.length > 0 && (
          <ul>
            {applied.errors.slice(0, 5).map((msg, i) => <li key={i}>{msg}</li>)}
            {applied.errors.length > 5 && <li>…and {plural(applied.errors.length - 5, 'more problem')}</li>}
          </ul>
        )}
      </div>
    </div>
  ) : null;

  return (
    <>
      <Group title="Files" footer="Renaming only changes file names. Files stay in their folder, and nothing is deleted.">
        {roots.length === 0 ? (
          <Row label="No library folder is online" hint="Add a library folder in Settings → Library, or wait for a disconnected drive to come back." />
        ) : (
          <>
            <Row label="Library folder">
              <Select label="Library folder" value={id ?? 0} options={roots.map((r) => ({ value: r.id, label: r.name }))} onChange={pickRoot} />
            </Row>
            <Row label="Folder" hint={foldersBusy ? 'Looking for subfolders…' : 'Rename the whole folder, or one subfolder inside it.'}>
              <Select label="Folder" value={dir} options={dirOptions} onChange={pickDir} />
              {foldersBusy && <Spinner size={13} />}
            </Row>
            <Row label="Include subfolders" hint="Off: only the files directly in this folder are renamed.">
              <Switch label="Include subfolders" checked={recursive} onChange={setRecursive} />
            </Row>
          </>
        )}
      </Group>

      <Group title="New names">
        <Row stack label="Presets" hint="A preset sets the name pattern and sort order. Your find and replace and numbering stay as they are.">
          <div className="rn-presets" role="group" aria-label="Presets">
            {RENAME_PRESETS.map((p) => (
              <button key={p.id} type="button" className="btn btn--sm rn-preset" aria-pressed={presetOn(p)} onClick={() => patch(p.rules)}>
                {p.label}
              </button>
            ))}
            <button type="button" className="btn btn--sm btn--plain" onClick={() => setRules(DEFAULT_RULES)}>Reset rules</button>
          </div>
        </Row>

        <Row stack label={<label htmlFor={dom('pattern')}>Name pattern</label>} hint="The extension is always kept.">
          <div className="rn-stack">
            <input
              id={dom('pattern')}
              ref={templateRef}
              className="field rn-pattern"
              value={rules.template}
              spellCheck={false}
              autoComplete="off"
              placeholder="{clean}"
              onChange={(e) => patch({ template: e.target.value })}
              aria-invalid={errors.template ? true : undefined}
              aria-describedby={[dom('help'), errors.template ? dom('pattern-err') : ''].filter(Boolean).join(' ')}
            />
            {errors.template && <p id={dom('pattern-err')} className="rn-problem">{errors.template}</p>}
            <TokenChips onInsert={insertToken} />
            <p id={dom('help')} className="rn-help secondary t-footnote">{PATTERN_HELP}</p>
            {example && <p className="rn-example">Example: <span className="mono">{splitRel(example.to).name}</span></p>}
          </div>
        </Row>

        <Row stack label="Find and replace" hint="Replaces text in the file names. Leave Find empty to skip it.">
          <div className="rn-stack">
            <div className="rn-grid2">
              <label className="rn-field">
                <span className="rn-field__label t-footnote">Find</span>
                <input
                  className="field"
                  value={rules.find}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => patch({ find: e.target.value })}
                  aria-invalid={errors.find ? true : undefined}
                  aria-describedby={errors.find ? dom('find-err') : undefined}
                />
              </label>
              <label className="rn-field">
                <span className="rn-field__label t-footnote">Replace with</span>
                <input className="field" value={rules.replace} spellCheck={false} autoComplete="off" onChange={(e) => patch({ replace: e.target.value })} />
              </label>
            </div>
            {errors.find && <p id={dom('find-err')} className="rn-problem">{errors.find}</p>}
          </div>
        </Row>
        <Row label="Regular expression" hint="Read Find as a pattern, such as \d+ for any number.">
          <Switch label="Regular expression" checked={rules.regex} onChange={(regex) => patch({ regex })} />
        </Row>
        <Row label="Match case" hint="Off: “Heat” also matches “heat”.">
          <Switch label="Match case" checked={rules.matchCase} onChange={(matchCase) => patch({ matchCase })} />
        </Row>
        <Row label="Letter case">
          <Select label="Letter case" value={rules.caseMode} options={CASE_OPTIONS} onChange={(caseMode) => patch({ caseMode })} />
        </Row>
      </Group>

      <Group title="Order and numbers" footer="Numbers are given out in the sort order above.">
        <Row label="Sort by">
          <Select label="Sort by" value={rules.sort} options={SORT_OPTIONS} onChange={(sort) => patch({ sort })} />
        </Row>
        <Row label="Reverse order">
          <Switch label="Reverse order" checked={rules.descending} onChange={(descending) => patch({ descending })} />
        </Row>
        <Row
          label={<label htmlFor={dom('start')}>Start number</label>}
          hint={errors.start ? <span id={dom('start-err')} className="rn-problem">{errors.start}</span> : 'The first number the Number token shows.'}
        >
          <input
            id={dom('start')}
            type="number"
            step={1}
            className="field rn-num"
            value={Number.isFinite(rules.start) ? rules.start : ''}
            onChange={(e) => patch({ start: e.target.valueAsNumber })}
            aria-invalid={errors.start ? true : undefined}
            aria-describedby={errors.start ? dom('start-err') : undefined}
          />
        </Row>
        <Row
          label={<label htmlFor={dom('step')}>Step</label>}
          hint={errors.step ? <span id={dom('step-err')} className="rn-problem">{errors.step}</span> : 'How much each number goes up by. Use a negative step to count down.'}
        >
          <input
            id={dom('step')}
            type="number"
            step={1}
            className="field rn-num"
            value={Number.isFinite(rules.step) ? rules.step : ''}
            onChange={(e) => patch({ step: e.target.valueAsNumber })}
            aria-invalid={errors.step ? true : undefined}
            aria-describedby={errors.step ? dom('step-err') : undefined}
          />
        </Row>
        <Row label="Restart numbering in each folder" hint="Off: the count keeps going across folders.">
          <Switch label="Restart numbering in each folder" checked={rules.numberPerFolder} onChange={(numberPerFolder) => patch({ numberPerFolder })} />
        </Row>
      </Group>

      <Group
        title="Preview"
        action={(
          <Button variant="primary" onClick={() => void rename()} disabled={!canRename}>
            {busy === 'apply' ? <><Spinner size={13} /> Renaming…</> : renameLabel}
          </Button>
        )}
      >
        <Row label={<span role="status" aria-live="polite">{statusLine}</span>} hint="Nothing is overwritten. Conflicts and names that are not allowed are skipped.">
          {pending && <Spinner size={13} />}
          <IconButton icon={RefreshCw} label="Refresh preview" onClick={refresh} disabled={request === null || busy !== null} />
        </Row>

        {shown !== null && !blocked && shown.entries.length > 0 && (
          <>
            <Row label="Choose files" hint="All and None cover every file, not just the ones listed.">
              <div className="rn-toolbar">
                <button type="button" className="btn btn--sm btn--plain" onClick={tickAll} disabled={busy !== null || exclude.length === 0} aria-label="Tick every file to rename">All</button>
                <button type="button" className="btn btn--sm btn--plain" onClick={untickAll} disabled={busy !== null || shown.counts.rename + shown.counts.excluded === 0} aria-label="Untick every file">None</button>
              </div>
            </Row>
            <Row label="Show only changes" hint="Hides files that already have their new name.">
              <Switch label="Show only changes" checked={onlyChanges} onChange={setOnlyChanges} />
            </Row>
          </>
        )}

        {planNotice}
        {applyNotice}

        {!blocked && shown !== null && (
          filtered.length === 0 ? (
            <Row
              label={shown.entries.length === 0 ? 'No library files were found here.' : 'Every file already has its new name.'}
              hint={shown.entries.length === 0 ? (recursive ? 'Try another folder.' : 'Turn on Include subfolders to look deeper.') : undefined}
            >
              {shown.entries.length > 0 && <Button size="sm" onClick={() => setOnlyChanges(false)}>Show all files</Button>}
            </Row>
          ) : (
            <>
              <ol className={`rn-list${current === null ? ' is-stale' : ''}`} aria-label="Files and their new names" aria-busy={current === null}>
                {visible.map((e) => (
                  <PreviewRow key={e.from} entry={e} ticked={!excluded.has(e.from)} deep={recursive} onToggle={() => toggleFile(e.from)} />
                ))}
              </ol>
              {hidden > 0 && (
                <Row
                  label={`Showing the first ${RENDER_CAP.toLocaleString()} of ${filtered.length.toLocaleString()}`}
                  hint={`${plural(hidden, 'more file')} hidden to keep the list quick. Renaming still covers every file.`}
                />
              )}
            </>
          )
        )}
      </Group>

      {history.length > 0 && (
        <Group title="Recent renames" footer="Undo puts each file in a batch back under its old name.">
          {history.slice(0, 10).map((b) => (
            <HistoryRow key={b.id} batch={b} busy={busy !== null} onUndo={() => void undo(b.id)} />
          ))}
        </Group>
      )}
    </>
  );
}

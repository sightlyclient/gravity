import { ArrowRight, Ban, Check, CircleSlash, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { RenameBatchInfo, RenameBatchState, RenameEntry, RenameRules, RenameStatus } from '@shared/rename';
import { Icon } from '../../components/ui';
import { Row } from './parts';

/** Rows drawn in the preview. Renaming still covers every file; the cap only keeps the page quick. */
export const RENDER_CAP = 500;

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Splits a library-relative path (always `/`) into its folder and file name. */
export function splitRel(rel: string): { dir: string; name: string } {
  const i = rel.lastIndexOf('/');
  return i < 0 ? { dir: '', name: rel } : { dir: rel.slice(0, i), name: rel.slice(i + 1) };
}

export type RuleErrors = Partial<Record<'template' | 'find' | 'start' | 'step', string>>;

/** Checked before the planner is asked, so each problem is shown beside the field that causes it. */
export function checkRules(r: RenameRules): RuleErrors {
  const errors: RuleErrors = {};
  if (r.template.trim() === '') errors.template = 'Enter a name pattern, or pick a preset above.';
  const unknown = [...r.template.matchAll(/\{([A-Za-z]+)(?::(\d{1,2}))?\}/g)].map((m) => m[1]!).find((name) => !TOKEN_NAMES.has(name));
  if (unknown && !errors.template) errors.template = `Unknown token {${unknown}}. Click a token below to insert a valid one.`;
  if (r.regex && r.find !== '') {
    try {
      new RegExp(r.find, r.matchCase ? 'g' : 'gi');
    } catch (err) {
      errors.find = `Not a valid pattern: ${(err as Error).message}`;
    }
  }
  if (!Number.isInteger(r.start) || Math.abs(r.start) > 1_000_000) errors.start = 'Enter a whole number, such as 1.';
  if (!Number.isInteger(r.step) || r.step === 0 || Math.abs(r.step) > 1000) errors.step = 'Enter a whole number other than 0, such as 1.';
  return errors;
}

export const TOKEN_CHIPS: { label: string; token: string; optional?: boolean }[] = [
  { label: 'Original name', token: '{name}' },
  { label: 'Clean name', token: '{clean}' },
  { label: 'Title', token: '{title}' },
  { label: 'Show', token: '{show}' },
  { label: 'Season', token: '{season}' },
  { label: 'Episode', token: '{episode}' },
  { label: 'Episode code', token: '{code}' },
  { label: 'Year', token: '{year}' },
  { label: 'Artist', token: '{artist}' },
  { label: 'Album', token: '{album}' },
  { label: 'Track', token: '{track}' },
  { label: 'Disc', token: '{disc}' },
  { label: 'Number', token: '{n}' },
  { label: 'Folder', token: '{folder}' },
  { label: 'Date', token: '{date}' },
  { label: 'Height', token: '{height}' },
  { label: 'Optional part', token: '<…>', optional: true }
];

/** The names the planner accepts inside braces (its KNOWN_TOKENS in shared/rename.ts). */
const TOKEN_NAMES = new Set(TOKEN_CHIPS.filter((c) => c.token.startsWith('{')).map((c) => c.token.slice(1, -1)));

export function TokenChips({ onInsert }: { onInsert: (token: string, optional: boolean) => void }) {
  return (
    <div className="rn-chips" role="group" aria-label="Insert a token at the cursor">
      {TOKEN_CHIPS.map((c) => (
        <button key={c.token} type="button" className="rn-chip" title={`Insert ${c.token}`} onClick={() => onInsert(c.token, !!c.optional)}>
          <span>{c.label}</span>
          <code>{c.token}</code>
        </button>
      ))}
    </div>
  );
}

/** Every status has a word and an icon, so the preview never relies on colour alone. */
const STATUS: Record<RenameStatus, { label: string; icon: LucideIcon }> = {
  rename: { label: 'Will rename', icon: ArrowRight },
  same: { label: 'Already named', icon: Check },
  conflict: { label: 'Conflict', icon: TriangleAlert },
  invalid: { label: 'Can’t rename', icon: Ban },
  excluded: { label: 'Unticked', icon: CircleSlash }
};

export function PreviewRow({ entry, ticked, deep, onToggle }: { entry: RenameEntry; ticked: boolean; deep: boolean; onToggle: () => void }) {
  const selectable = entry.status === 'rename' || entry.status === 'excluded';
  // A row the user has just unticked reads as unticked while the preview catches up.
  const status: RenameStatus = selectable && !ticked ? 'excluded' : entry.status;
  const label = STATUS[status];
  const from = splitRel(entry.from);
  const to = splitRel(entry.to);
  const extras = entry.sidecars.length;
  const meta = [deep ? from.dir : '', entry.recognised, extras > 0 ? `+${plural(extras, 'linked file')}` : ''].filter(Boolean).join(' · ');
  const problem = status === 'conflict'
    ? (entry.reason || 'Another file already has this name.')
    : status === 'invalid' ? (entry.reason || 'This name is not allowed.') : null;

  return (
    <li className={`rn-row rn-row--${status}`}>
      <div className="rn-row__check">
        {selectable
          ? <input type="checkbox" checked={ticked} onChange={onToggle} aria-label={`Include ${from.name} in the rename`} />
          : <input type="checkbox" checked={false} disabled aria-label={`${from.name}: ${label.label.toLowerCase()}, so it cannot be included`} />}
      </div>
      <div className="rn-row__names">
        <span className="rn-row__from truncate" title={entry.from}>{from.name}</span>
        {entry.to !== entry.from && (
          <span className="rn-row__to" title={entry.to}>
            <Icon as={ArrowRight} size={13} strokeWidth={2.2} />
            <span className="truncate">{to.name}</span>
          </span>
        )}
        {meta && <span className="rn-row__meta secondary t-footnote truncate" title={meta}>{meta}</span>}
        {problem && <span className="rn-row__reason t-footnote">{problem}</span>}
      </div>
      <span className={`rn-status rn-status--${status}`}>
        <Icon as={label.icon} size={12} strokeWidth={2.2} />
        {label.label}
      </span>
    </li>
  );
}

const BATCH_STATE: Record<RenameBatchState, string> = {
  running: 'In progress',
  done: 'Renamed',
  undone: 'Undone',
  'rolled-back': 'Rolled back after a problem; every file kept its old name',
  'needs-attention': 'Needs attention: some files could not be put back. Check the folder.'
};

export function HistoryRow({ batch, busy, onUndo }: { batch: RenameBatchInfo; busy: boolean; onUndo: () => void }) {
  const what = `${batch.rootName} · ${plural(batch.count, 'file')}`;
  return (
    <Row label={what} hint={`${new Date(batch.at).toLocaleString()} · ${BATCH_STATE[batch.state]}`}>
      {batch.state === 'done' && (
        <button type="button" className="btn btn--sm" onClick={onUndo} disabled={busy} aria-label={`Undo the rename of ${what}`}>Undo</button>
      )}
    </Row>
  );
}

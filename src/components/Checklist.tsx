import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { cva } from 'class-variance-authority';
import { AnimatePresence, motion } from 'motion/react';
import { expand, fade, snap } from '../lib/motion';
import { cn } from '../lib/cn';
import { adminSaveEntry, doneChanges, logEntries, undoOf, type Actor } from '../lib/db';
import { looksLikeQuran, rangeLabel, trackerOf, withPlace } from '../lib/quran';
import { QuranPlaceSheet } from './QuranPlace';
import type { DayLog, EntryStatus, LogEntry, Mamool } from '../types';
import { entryFraction } from '../lib/scoring';
import { IconCheck, IconHalf, IconX } from './icons';
import { useUndo } from './Undo';

function fmt(n: number) {
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

export function targetLabel(m: Pick<Mamool, 'target' | 'unit'>) {
  return `${fmt(m.target)}${m.unit ? ` ${m.unit}` : ''}`;
}

function statusText(e: LogEntry | undefined, m: Pick<Mamool, 'target' | 'unit'>) {
  if (!e) return 'not logged';
  if (e.status === 'done') return 'done';
  if (e.status === 'missed') return 'missed';
  return `${fmt(e.amount)} of ${targetLabel(m)}`;
}

/** Counted mamoolaat (e.g. 100 tasbeeh) get a slider to set how many were done. */
const isCounted = (m: Pick<Mamool, 'target'>) => m.target > 1;

const STATUS: Record<EntryStatus, { label: string; icon: ReactNode }> = {
  done: { label: 'Done', icon: <IconCheck size={18} /> },
  partial: { label: 'Partly', icon: <IconHalf size={16} /> },
  missed: { label: 'Missed', icon: <IconX size={16} /> },
};

/** Status buttons as cva variants (the shadcn/ui pattern): which status × whether it's chosen × row layout. */
const statusButton = cva(
  'relative inline-flex items-center justify-center transition-[background-color,border-color,color] duration-300 ease-calm disabled:cursor-not-allowed disabled:opacity-50',
  {
    variants: {
      status: { done: '', partial: '', missed: '' },
      on: { true: '', false: '' },
      layout: {
        full: 'min-h-11 gap-1.5 rounded-md border text-[15px]',
        compact: 'h-11 w-11 gap-1.5 rounded-full border sm:w-auto sm:min-w-24 sm:px-3',
        /** The main "Done" control on a full row: a circle you tick. */
        circle: 'h-11 w-11 shrink-0 rounded-full border',
        /** Secondary statuses on a full row: quiet text buttons. */
        text: '-ml-2 min-h-11 gap-1.5 rounded-md px-2 text-[13px]',
      },
    },
    compoundVariants: [
      { status: 'done', on: false, layout: ['full', 'compact', 'circle'], class: 'border-slate-300 text-slate-500 hover:border-brand-500 hover:text-brand-700' },
      { status: 'done', on: true, layout: ['full', 'compact', 'circle'], class: 'border-primary bg-primary text-on-primary' },
      { status: ['partial', 'missed'], on: false, layout: ['full', 'compact'], class: 'border-slate-200 text-slate-500 hover:border-slate-300' },
      { status: 'partial', on: true, layout: ['full', 'compact'], class: 'border-amber-200 bg-amber-50 text-amber-900' },
      { status: 'missed', on: true, layout: ['full', 'compact'], class: 'border-red-200 bg-red-50 text-red-800' },
      { status: ['partial', 'missed'], on: false, layout: 'text', class: 'text-slate-500 hover:text-slate-800' },
      { status: 'partial', on: true, layout: 'text', class: 'text-amber-800' },
      { status: 'missed', on: true, layout: 'text', class: 'text-red-800' },
    ],
  },
);

function StatusButton({
  s,
  on,
  layout,
  disabled,
  onClick,
  icon,
  label,
  iconOnlyOnPhone,
}: {
  s: EntryStatus;
  on: boolean;
  layout: 'full' | 'compact' | 'circle' | 'text';
  disabled: boolean;
  onClick: () => void;
  icon: ReactNode;
  label: string;
  iconOnlyOnPhone?: boolean;
}) {
  const iconOnly = layout === 'circle';
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-pressed={on}
      aria-label={iconOnlyOnPhone || iconOnly ? label : undefined}
      title={iconOnlyOnPhone || iconOnly ? label : undefined}
      className={statusButton({ status: s, on, layout })}
    >
      {/* the tick draws in when chosen; nothing bounces */}
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={String(on)}
          className="inline-flex"
          initial={{ opacity: 0, scale: 0.85 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, transition: fade }}
          transition={snap}
        >
          {icon}
        </motion.span>
      </AnimatePresence>
      {!iconOnly && (
        <span className={cn(iconOnlyOnPhone && 'hidden text-sm sm:inline')} aria-hidden={iconOnlyOnPhone || undefined}>
          {label}
        </span>
      )}
    </button>
  );
}

/** Bigger icons for the one-line rows, where the icon alone carries the meaning on a phone. */
const COMPACT_ICON: Record<EntryStatus, ReactNode> = {
  done: <IconCheck size={24} />,
  partial: <IconHalf size={22} />,
  missed: <IconX size={22} />,
};

/** Left-edge mark showing the row's state at a glance. */
function edge(status: EntryStatus | undefined) {
  if (status === 'done') return 'before:bg-brand-700';
  if (status === 'partial') return 'before:bg-amber-500';
  if (status === 'missed') return 'before:bg-red-400';
  return 'before:bg-transparent';
}

/** Drag (or arrow-key) to set the count; it saves when you let go, so one drag is one write. */
function CountSlider({ m, value, disabled, onCommit }: { m: Mamool; value: number; disabled: boolean; onCommit: (n: number) => void }) {
  const [draft, setDraft] = useState(value);
  const [dragging, setDragging] = useState(false);
  const pending = useRef(false);
  // follow saved changes (Done tapped, Undo, another device) unless mid-drag
  useEffect(() => {
    if (!dragging) setDraft(value);
  }, [value, dragging]);
  const commit = () => {
    setDragging(false);
    if (!pending.current) return;
    pending.current = false;
    if (draft !== value) onCommit(draft);
  };
  const step = Number.isInteger(m.target) ? 1 : 0.25;
  const pct = m.target > 0 ? Math.min(100, (draft / m.target) * 100) : 0;
  return (
    <div className="flex items-center gap-3 pt-1">
      <input
        type="range"
        className="count-slider min-w-0 flex-1"
        style={{ ['--fill' as string]: `${pct}%` }}
        min={0}
        max={m.target}
        step={step}
        value={draft}
        disabled={disabled}
        onChange={(e) => {
          setDragging(true);
          pending.current = true;
          setDraft(Number(e.target.value));
        }}
        onPointerUp={commit}
        onPointerCancel={commit}
        onKeyUp={commit}
        onBlur={commit}
        aria-label={`How much of ${m.name}`}
        aria-valuetext={`${fmt(draft)} of ${targetLabel(m)}`}
      />
      <span className="num min-w-16 shrink-0 text-right text-sm text-slate-600" aria-hidden>
        <span className={cn('font-medium', draft >= m.target ? 'text-brand-700' : draft > 0 ? 'text-amber-800' : 'text-slate-500')}>{fmt(draft)}</span>
        <span className="text-slate-400"> / {fmt(m.target)}</span>
      </span>
    </div>
  );
}

/** How a row's change is saved, when it isn't simply "the entry is now this". */
interface How {
  /** What the day holds for this mamool right now, when the row can't know (an Undo, later). null = nothing. */
  was?: LogEntry | null;
  /** Save the entry as given, with its own note of what was read. */
  exact?: boolean;
  /** Something else was read: tick it without moving the place in the Quran. */
  keepPlace?: boolean;
}

/** The mamool's place in the Quran: a button for its owner, plain text for anyone else. */
function NextUp({ text, onPlace }: { text: string; onPlace?: () => void }) {
  if (!onPlace) return <div className="num mt-0.5 text-sm text-slate-600">{text}</div>;
  return (
    <button type="button" onClick={onPlace} className="num -ml-1 inline-flex min-h-11 flex-wrap items-center gap-x-1.5 rounded-md px-1 text-left text-sm text-brand-700 hover:text-brand-900" aria-label={`${text}. Change my place`}>
      {text}
      <span className="text-xs text-slate-500 underline underline-offset-2">Change</span>
    </button>
  );
}

function MamoolRow({
  m,
  entry,
  editable,
  showPercent,
  compact,
  onChange,
  onPlace,
}: {
  m: Mamool;
  entry: LogEntry | undefined;
  editable: boolean;
  showPercent: boolean;
  compact?: boolean;
  onChange: (e: LogEntry | null, how?: How) => void;
  /** Open the "my place in the Quran" sheet for this mamool (only its owner gets this). */
  onPlace?: () => void;
}) {
  const undo = useUndo();
  const t = trackerOf(m);
  const read = entry?.q ? rangeLabel(entry.q.by, entry.q.from, entry.q.n) : null;
  const nextUp = t ? `Next: ${rangeLabel(t.by, t.pos, t.step)}` : null;
  /** Put an entry back exactly as it was (its note of what was read included). */
  const putBack = (prev: LogEntry) => onChange(prev, { was: null, exact: true });
  const amountId = useId();
  const [editingPartial, setEditingPartial] = useState(false);
  const [amount, setAmount] = useState<string>(entry?.status === 'partial' ? String(entry.amount) : '');
  const status = entry?.status;
  const f = entryFraction(entry);

  const set = (s: EntryStatus) => {
    if (!editable) return;
    if (s === 'partial') {
      setEditingPartial(true);
      setAmount(entry?.status === 'partial' ? String(entry.amount) : fmt(Math.max(1, Math.round(m.target / 2))));
      return;
    }
    setEditingPartial(false);
    if (status === s) {
      // tap again to clear (with Undo, since a mis-tap is easy on a phone)
      const prev = entry;
      onChange(null);
      if (prev) undo.undoable(`Cleared “${m.name}”`, () => putBack(prev));
    } else onChange({ status: s, amount: s === 'done' ? m.target : 0, target: m.target });
  };

  /** Count from the slider: the target makes it "done", 0 clears it. */
  const slide = (n: number) => {
    if (!editable) return;
    setEditingPartial(false);
    const prev = entry;
    if (n >= m.target) onChange({ status: 'done', amount: m.target, target: m.target });
    else if (n <= 0) {
      onChange(null);
      if (prev) undo.undoable(`Cleared “${m.name}”`, () => putBack(prev));
    } else onChange({ status: 'partial', amount: n, target: m.target });
  };
  const count = entry ? (entry.status === 'done' ? m.target : entry.amount) : 0;

  const savePartial = () => {
    const a = Math.max(0, Number(amount) || 0);
    setEditingPartial(false);
    if (a >= m.target) onChange({ status: 'done', amount: m.target, target: m.target });
    else if (a <= 0) onChange({ status: 'missed', amount: 0, target: m.target });
    else onChange({ status: 'partial', amount: a, target: m.target });
  };

  if (compact) {
    return (
      <li className={`relative px-3 py-2.5 before:absolute before:inset-y-2.5 sm:px-4 before:left-0 before:w-[3px] before:rounded-r-full before:transition-colors ${edge(status)}`}>
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="line-clamp-2 text-[15px] leading-snug font-medium break-words text-slate-900 sm:text-base" dir="auto" title={m.name}>
              {m.name}
            </div>
            <div className="num mt-0.5 truncate text-xs text-slate-500 sm:text-sm" dir="auto">
              {status === 'partial' && entry ? (
                <>
                  <span className="font-medium text-amber-800">{fmt(entry.amount)}</span> of {targetLabel(m)}
                </>
              ) : (
                targetLabel(m)
              )}
              {read && <> · {read}</>}
            </div>
            {nextUp && <NextUp text={nextUp} onPlace={onPlace} />}
          </div>
          <span className="sr-only" aria-live="polite">
            {m.name}: {statusText(entry, m)}
          </span>
          <div className="flex shrink-0 items-center gap-2" role="group" aria-label={`${m.name} status`}>
            {(Object.keys(STATUS) as EntryStatus[]).map((s) => (
              <StatusButton
                key={s}
                s={s}
                on={status === s}
                layout="compact"
                disabled={!editable}
                onClick={() => set(s)}
                icon={COMPACT_ICON[s]}
                label={STATUS[s].label}
                iconOnlyOnPhone
              />
            ))}
          </div>
        </div>
      {editingPartial && (
        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            className="btn-secondary h-11 w-11 shrink-0 px-0 text-xl"
            aria-label={`Less ${m.name}`}
            onClick={() => setAmount(String(Math.max(0, (Number(amount) || 0) - 1)))}
          >
            −
          </button>
          <input
            id={amountId}
            className="input num text-center text-lg"
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            aria-label={`Amount of ${m.name}`}
            autoFocus
          />
          <button type="button" className="btn-secondary h-11 w-11 shrink-0 px-0 text-xl" aria-label={`More ${m.name}`} onClick={() => setAmount(String((Number(amount) || 0) + 1))}>
            +
          </button>
          <button type="button" className="btn-primary shrink-0" onClick={savePartial}>
            Save
          </button>
        </div>
      )}
      </li>
    );
  }

  return (
    <li className="relative py-4">
      <span className="sr-only" aria-live="polite">
        {m.name}: {statusText(entry, m)}
      </span>
      <div className="flex items-center gap-3" role="group" aria-label={`${m.name} status`}>
        <div className="min-w-0 flex-1">
          <div className="text-[17px] leading-snug break-words text-slate-900" dir="auto">
            {m.name}
          </div>
          <div className="num mt-0.5 text-sm text-slate-500" dir="auto">
            {status === 'partial' && entry ? (
              <>
                <span className="font-medium text-amber-800">{fmt(entry.amount)}</span> of {targetLabel(m)}
                {read && <> · {read}</>}
              </>
            ) : status === 'done' ? (
              <span className="text-brand-700">Done · {read ?? (t ? 'something else read' : targetLabel(m))}</span>
            ) : (
              targetLabel(m)
            )}
            {showPercent && entry && <span className="ml-2 font-medium">· {Math.round(f * 100)}%</span>}
          </div>
          {nextUp && <NextUp text={nextUp} onPlace={onPlace} />}
          <AnimatePresence initial={false}>
          {status !== 'done' && (
          <motion.div
            key="chips"
            className="overflow-hidden"
            {...expand}
          >
          <div className="flex flex-wrap items-center gap-x-4 pt-1">
            {(['partial', 'missed'] as EntryStatus[]).map((s) => (
              <StatusButton key={s} s={s} on={status === s} layout="text" disabled={!editable} onClick={() => set(s)} icon={STATUS[s].icon} label={STATUS[s].label} />
            ))}
            {editable && onPlace && t && (
              <button
                type="button"
                className="-ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-[13px] text-slate-500 hover:text-slate-800"
                title="Tick it done without moving your place"
                onClick={() => {
                  setEditingPartial(false);
                  onChange({ status: 'done', amount: m.target, target: m.target }, { keepPlace: true });
                }}
              >
                <IconCheck size={16} />
                Read something else
              </button>
            )}
            {editable && onPlace && !t && looksLikeQuran(m) && (
              <button type="button" className="inline-flex min-h-11 items-center rounded-md px-1 text-[13px] text-brand-700 hover:text-brand-900" onClick={onPlace}>
                Keep my place
              </button>
            )}
          </div>
          </motion.div>
          )}
          </AnimatePresence>
          {editable && isCounted(m) && <CountSlider m={m} value={count} disabled={!editable} onCommit={slide} />}
        </div>
        <StatusButton s="done" on={status === 'done'} layout="circle" disabled={!editable} onClick={() => set('done')} icon={<IconCheck size={20} weight={status === 'done' ? 'bold' : 'regular'} />} label="Done" />
      </div>
      {editingPartial && (
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            className="btn-secondary h-11 w-11 shrink-0 px-0 text-xl"
            aria-label={`Less ${m.name}`}
            onClick={() => setAmount(String(Math.max(0, (Number(amount) || 0) - 1)))}
          >
            −
          </button>
          <input
            id={amountId}
            className="input num text-center text-lg"
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            aria-label={`Amount of ${m.name}`}
            autoFocus
          />
          <button type="button" className="btn-secondary h-11 w-11 shrink-0 px-0 text-xl" aria-label={`More ${m.name}`} onClick={() => setAmount(String((Number(amount) || 0) + 1))}>
            +
          </button>
          <button type="button" className="btn-primary shrink-0" onClick={savePartial}>
            Save
          </button>
        </div>
      )}
    </li>
  );
}

export function Checklist({
  uid,
  day,
  mamoolaat,
  log,
  editable,
  asAdmin,
  self,
  compact,
  hideMarkRest,
}: {
  uid: string;
  day: string;
  mamoolaat: Mamool[];
  log: DayLog | undefined;
  editable: boolean;
  /** When the admin edits a student's day: the edit is stamped and audited. */
  asAdmin?: Actor;
  /** When the admin logs their OWN mamool (stamped as themselves, not audited). */
  self?: Actor;
  /** One line per mamool: name on the left, status buttons on the right. */
  compact?: boolean;
  /** The page shows its own big "mark the rest done" button instead. */
  hideMarkRest?: boolean;
}) {
  const undo = useUndo();
  const [placing, setPlacing] = useState<string | null>(null);
  const remaining = mamoolaat.filter((m) => !log?.entries?.[m.id]);
  const markRest = () => {
    const changes = doneChanges(remaining);
    logEntries(uid, day, changes, self);
    undo.undoable(`Marked ${remaining.length} done`, () => logEntries(uid, day, undoOf(changes), self));
  };
  const change = (m: Mamool, e: LogEntry | null, how: How = {}) => {
    if (asAdmin) return adminSaveEntry(uid, day, m, e, asAdmin);
    const was = how.was === undefined ? log?.entries?.[m.id] : (how.was ?? undefined);
    logEntries(uid, day, [{ m, was, next: how.exact ? e : withPlace(m, was, e, how.keepPlace) }], self);
  };
  /** Only the owner keeps a place, and only on their own mamoolaat (not the app's Friday ones). */
  const canPlace = (m: Mamool) => !asAdmin && m.createdBy !== 'app';
  return (
    <div className="flex flex-col gap-2">
      {editable && !asAdmin && !hideMarkRest && remaining.length > 0 && (
        <button
          type="button"
          onClick={markRest}
          className="inline-flex min-h-11 items-center justify-center gap-1.5 self-end px-1 text-sm text-brand-700 hover:text-brand-900"
        >
          <IconCheck size={16} />
          {remaining.length === mamoolaat.length ? 'Mark all done' : `Mark the other ${remaining.length} done`}
        </button>
      )}
      <ul className="divide-y divide-slate-200 border-y border-slate-200" aria-label="Checklist">
        {mamoolaat.map((m) => (
          <MamoolRow
            key={m.id + day}
            m={m}
            entry={log?.entries?.[m.id]}
            editable={editable}
            showPercent={!!asAdmin}
            compact={compact}
            onChange={(e, how) => change(m, e, how)}
            onPlace={canPlace(m) ? () => setPlacing(m.id) : undefined}
          />
        ))}
      </ul>
      <QuranPlaceSheet uid={uid} mamool={mamoolaat.find((m) => m.id === placing) ?? null} onClose={() => setPlacing(null)} />
    </div>
  );
}

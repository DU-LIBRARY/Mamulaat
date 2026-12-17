import { useId, useState, type FormEvent } from 'react';
import { addMamool, deleteMamoolForever, removeMamool, reorderMamoolaat, restoreMamool, updateMamool, type Actor } from '../lib/db';
import { findOverlaps } from '../lib/names';
import type { Mamool } from '../types';
import { targetLabel } from './Checklist';
import { EmptyState } from './ui';
import { useDialog } from './Dialog';
import { IconPlus } from './icons';
import { useUndo } from './Undo';
import { looksLikeQuran, rangeLabel, trackerOf } from '../lib/quran';
import { QuranPlaceSheet } from './QuranPlace';

export const SUGGESTIONS: Array<{ name: string; target: number; unit: string }> = [
  { name: 'Quran tilawat', target: 1, unit: 'juz' },
  { name: 'Tasbeeh', target: 100, unit: 'times' },
  { name: 'Durood Shareef', target: 100, unit: 'times' },
  { name: 'Istighfar', target: 100, unit: 'times' },
  { name: 'Morning & evening adhkar', target: 1, unit: '' },
  { name: 'Tahajjud', target: 2, unit: 'rakat' },
  { name: 'Hifz revision', target: 1, unit: 'page' },
  { name: 'سورۃ الملک', target: 1, unit: '' },
];

export function MamoolForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial?: { name: string; target: number; unit: string };
  submitLabel: string;
  onSubmit: (v: { name: string; target: number; unit: string }) => void;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [target, setTarget] = useState(String(initial?.target ?? 1));
  const [unit, setUnit] = useState(initial?.unit ?? '');
  const id = useId();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = Number(target);
    if (!name.trim() || !(t > 0)) return;
    onSubmit({ name: name.trim(), target: t, unit: unit.trim() });
    if (!initial) {
      setName('');
      setTarget('1');
      setUnit('');
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div>
        <label className="label" htmlFor={`${id}-name`}>
          Name
        </label>
        <input id={`${id}-name`} className="input" dir="auto" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Quran, Tasbeeh, تسبیح" maxLength={120} required />
      </div>
      <div className="flex gap-2">
        <div className="w-28">
          <label className="label" htmlFor={`${id}-target`}>
            Target
          </label>
          <input id={`${id}-target`} className="input" type="number" inputMode="decimal" min={0.01} step="any" value={target} onChange={(e) => setTarget(e.target.value)} required />
        </div>
        <div className="flex-1">
          <label className="label" htmlFor={`${id}-unit`}>
            Unit (optional)
          </label>
          <input id={`${id}-unit`} className="input" dir="auto" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="juz, pages, times…" maxLength={40} />
        </div>
      </div>
      <div className="flex gap-2">
        <button className="btn-primary flex-1" type="submit">
          {submitLabel}
        </button>
        {onCancel && (
          <button className="btn-ghost" type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

export function MamoolEditor({ uid, all, today, actor, showSuggestions = false }: { uid: string; all: Mamool[]; today: string; actor: Actor; showSuggestions?: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [placing, setPlacing] = useState<string | null>(null);
  const { confirm } = useDialog();
  const undo = useUndo();
  const byAdmin = actor.uid !== uid;
  const active = all.filter((m) => m.active);
  const overlaps = findOverlaps(active);
  const removed = all.filter((m) => !m.active);
  const nextOrder = all.reduce((mx, m) => Math.max(mx, (m.order ?? 0) + 1), 0);

  const move = (i: number, dir: -1 | 1) => {
    const list = [...active];
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    reorderMamoolaat(uid, list, actor);
  };

  return (
    <div className="flex flex-col gap-4">
      {active.length === 0 ? (
        <EmptyState>No mamoolaat yet. Add the first one below.</EmptyState>
      ) : (
        <ul className="sheet">
          {active.map((m, i) => (
            <li key={m.id} className="px-3 py-2.5">
              {editing === m.id ? (
                <MamoolForm
                  initial={m}
                  submitLabel="Save"
                  onCancel={() => setEditing(null)}
                  onSubmit={(v) => {
                    updateMamool(uid, m, v, actor);
                    setEditing(null);
                  }}
                />
              ) : (
                <>
                <div className="flex items-center gap-2">
                  <div className="flex flex-col">
                    <button className="btn-ghost min-h-11 px-2.5 py-0" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${m.name} up`}>
                      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M2 8l4-4 4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                    </button>
                    <button className="btn-ghost min-h-11 px-2.5 py-0" onClick={() => move(i, 1)} disabled={i === active.length - 1} aria-label={`Move ${m.name} down`}>
                      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                    </button>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium break-words text-slate-900" dir="auto">
                      {m.name}
                    </div>
                    <div className="text-sm text-slate-500" dir="auto">
                      {targetLabel(m)}
                      {!m.fromClass && m.createdBy !== uid && <span className="chip ml-2 bg-gold-50 text-gold-900">Added by {byAdmin ? 'admin' : 'your teacher'}</span>}
                    </div>
                    {overlaps.has(m.id) && (
                      <div className="mt-1 text-xs text-amber-800" dir="auto">
                        Looks like “{overlaps.get(m.id)!.name}”. If it's the same, remove one of them.
                      </div>
                    )}
                  </div>
                  <button className="btn-secondary px-3" onClick={() => setEditing(m.id)} aria-label={`Edit ${m.name}`}>
                    Edit
                  </button>
                  <button
                    className="btn-ghost px-3 text-red-700 hover:bg-red-50 hover:text-red-800"
                    aria-label={`Remove ${m.name}`}
                    onClick={() => {
                      removeMamool(uid, m, today, actor);
                      undo.undoable(`Removed “${m.name}”`, () => restoreMamool(uid, { ...m, active: false, removedDate: today, optedOut: !!m.fromClass }, today, actor));
                    }}
                  >
                    Remove
                  </button>
                </div>
                <div className="pl-10">
                    {(() => {
                      const t = trackerOf(m);
                      const text = t ? `Next: ${rangeLabel(t.by, t.pos, t.step)}` : null;
                      // a place in the Quran belongs to whoever recites it: the teacher only sees it
                      if (byAdmin) return text && <div className="num mt-0.5 text-sm text-slate-600">{text}</div>;
                      if (!t && !looksLikeQuran(m)) return null;
                      return (
                        <button type="button" className="num -ml-1 inline-flex min-h-11 flex-wrap items-center gap-x-1.5 rounded-md px-1 text-left text-sm text-brand-700 hover:text-brand-900" onClick={() => setPlacing(m.id)}>
                          {text ?? 'Keep my place in the Quran'}
                          {text && <span className="text-xs text-slate-500 underline underline-offset-2">Change</span>}
                        </button>
                      );
                    })()}
                </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      <QuranPlaceSheet uid={uid} mamool={all.find((m) => m.id === placing) ?? null} onClose={() => setPlacing(null)} />

      <div className="card">
        <h2 className="section-title">Add a mamool</h2>
        <MamoolForm submitLabel="Add" onSubmit={(v) => addMamool(uid, v, nextOrder, today, actor)} />
        {showSuggestions && (
          <div className="mt-3">
            <div className="mb-2 text-xs text-slate-500">Common mamoolaat</div>
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS.filter((s) => !active.some((m) => m.name === s.name)).map((s, i) => (
                <button key={s.name} className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-slate-200 bg-surface px-3 text-sm text-slate-700 hover:border-brand-500 hover:text-brand-800" dir="auto" onClick={() => addMamool(uid, s, nextOrder + i, today, actor)}>
                  <IconPlus size={14} className="text-slate-400" />{s.name} {s.unit || s.target !== 1 ? <span className="text-slate-500">{targetLabel(s)}</span> : ''}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {removed.length > 0 && (
        <details className="card">
          <summary className="cursor-pointer text-sm font-medium text-slate-600">Removed ({removed.length})</summary>
          <ul className="mt-2 flex flex-col gap-2">
            {removed.map((m) => (
              <li key={m.id} className="flex items-center justify-between gap-2">
                <span className="text-slate-500 line-through" dir="auto">
                  {m.name} – {targetLabel(m)}
                </span>
                <span className="flex shrink-0 gap-1">
                  {/* A class mamool removed because they left the class comes back if they rejoin. */}
                  {(!m.fromClass || m.optedOut) && (
                    <button className="btn-ghost text-sm" onClick={() => restoreMamool(uid, m, today, actor)}>
                      Restore
                    </button>
                  )}
                  {byAdmin && (
                    <button
                      className="btn-ghost text-sm text-red-700 hover:bg-red-50"
                      onClick={async () => {
                        if (await confirm({ title: `Delete "${m.name}" forever?`, message: 'It disappears completely (it can no longer be restored). Entries already logged for it stop showing in the history.', confirmLabel: 'Delete forever', danger: true })) deleteMamoolForever(uid, m, actor);
                      }}
                    >
                      Delete forever
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

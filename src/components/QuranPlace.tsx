import { useState } from 'react';
import { setTracker } from '../lib/db';
import { placeOf, posOf, rangeLabel, rukuCount, rukuStartAyah, suggestTracker, SURAH_NAMES, TOTAL, trackerOf, UNIT } from '../lib/quran';
import { cn } from '../lib/cn';
import type { Mamool, TrackBy } from '../types';
import { Sheet } from './quiet';

const ORDINAL = ['1st', '2nd', '3rd', '4th'];

/** Set (or stop keeping) the student's place in the Quran for one mamool. */
export function QuranPlaceSheet({ uid, mamool, onClose }: { uid: string; mamool: Mamool | null; onClose: () => void }) {
  return (
    <Sheet open={!!mamool} onOpenChange={(o) => !o && onClose()} title="My place in the Quran">
      {mamool && <PlaceForm key={mamool.id} uid={uid} m={mamool} onClose={onClose} />}
    </Sheet>
  );
}

function PlaceForm({ uid, m, onClose }: { uid: string; m: Mamool; onClose: () => void }) {
  const existing = trackerOf(m);
  const start = existing ?? suggestTracker(m);
  const [by, setBy] = useState<TrackBy>(start.by);
  const [place, setPlace] = useState(placeOf(start.by, start.pos));
  const [step, setStep] = useState(String(start.step));
  const n = Math.min(TOTAL[by], Math.max(1, Math.trunc(Number(step)) || 1));
  const pos = posOf(by, place);

  const switchTo = (b: TrackBy) => {
    if (b === by) return;
    setBy(b);
    setPlace({ major: 1, minor: 1 });
    setStep('1');
  };
  const save = () => {
    // readings already finished (khatms) are kept when only the place within the Quran is moved
    const done = existing && existing.by === by ? Math.floor(existing.pos / TOTAL[by]) * TOTAL[by] : 0;
    setTracker(uid, m.id, { by, pos: done + pos, step: n });
    onClose();
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-slate-600" dir="auto">
        For “{m.name}”. Each time you mark it done, your place moves on, so you always see what to read next.
      </p>

      <div>
        <div className="label">Count by</div>
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="Count by">
          {(['quarter', 'ruku'] as TrackBy[]).map((b) => (
            <button
              key={b}
              type="button"
              aria-pressed={by === b}
              onClick={() => switchTo(b)}
              className={cn(
                'min-h-11 rounded-md border px-3 text-[15px] transition-colors',
                by === b ? 'border-primary bg-primary text-on-primary' : 'border-slate-300 text-slate-700 hover:border-brand-500',
              )}
            >
              {b === 'quarter' ? 'Quarters of a juz' : 'Ruku‘'}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="label">Next to read</div>
        <div className="flex gap-2">
          {by === 'quarter' ? (
            <>
              <select className="input flex-1" aria-label="Juz" value={place.major} onChange={(e) => setPlace({ ...place, major: Number(e.target.value) })}>
                {Array.from({ length: 30 }, (_, i) => (
                  <option key={i} value={i + 1}>
                    Juz {i + 1}
                  </option>
                ))}
              </select>
              <select className="input flex-1" aria-label="Quarter" value={place.minor} onChange={(e) => setPlace({ ...place, minor: Number(e.target.value) })}>
                {ORDINAL.map((o, i) => (
                  <option key={o} value={i + 1}>
                    {o} quarter
                  </option>
                ))}
              </select>
            </>
          ) : (
            <>
              <select className="input min-w-0 flex-1" aria-label="Surah" value={place.major} onChange={(e) => setPlace({ major: Number(e.target.value), minor: 1 })}>
                {SURAH_NAMES.map((name, i) => (
                  <option key={name} value={i + 1}>
                    {i + 1}. {name}
                  </option>
                ))}
              </select>
              <select className="input min-w-0 flex-1" aria-label="Ruku‘" value={place.minor} onChange={(e) => setPlace({ ...place, minor: Number(e.target.value) })}>
                {Array.from({ length: rukuCount(place.major) }, (_, i) => (
                  <option key={i} value={i + 1}>
                    Ruku‘ {i + 1} (ayah {rukuStartAyah(place.major, i + 1)})
                  </option>
                ))}
              </select>
            </>
          )}
        </div>
      </div>

      <div>
        <label className="label" htmlFor="place-step">
          Each day
        </label>
        <div className="flex items-center gap-2">
          <input id="place-step" className="input num w-24" type="number" inputMode="numeric" min={1} max={TOTAL[by]} step={1} value={step} onChange={(e) => setStep(e.target.value)} />
          <span className="text-[15px] text-slate-600">{n === 1 ? UNIT[by].one : UNIT[by].many}</span>
        </div>
      </div>

      <p className="num rounded-md bg-slate-100 px-3 py-2.5 text-[15px] text-slate-800">
        Next: <span className="font-medium">{rangeLabel(by, pos, n)}</span>
      </p>

      <div className="flex gap-2">
        <button type="button" className="btn-primary flex-1" onClick={save}>
          {existing ? 'Save' : 'Keep my place'}
        </button>
        {existing && (
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              setTracker(uid, m.id, null);
              onClose();
            }}
          >
            Stop
          </button>
        )}
      </div>
    </div>
  );
}

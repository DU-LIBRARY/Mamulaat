import { describe, expect, it } from 'vitest';
import { moved, placeDelta, placeLabel, placeOf, posOf, rangeLabel, RUKU_TOTAL, rukuCount, rukuStartAyah, suggestTracker, SURAH_NAMES, trackerOf, unitsRead, withPlace } from '../../src/lib/quran';
import type { LogEntry, QuranTracker } from '../../src/types';

const done: LogEntry = { status: 'done', amount: 1, target: 1 };
const tracked = (t: QuranTracker) => ({ tracker: t });

describe('places in the Quran', () => {
  it('has the 558 ruku‘ of the Indo-Pak mushaf, surah by surah', () => {
    expect(RUKU_TOTAL).toBe(558);
    expect(SURAH_NAMES).toHaveLength(114);
    expect([1, 2, 3, 4, 18, 36, 67, 78, 114].map(rukuCount)).toEqual([1, 40, 20, 24, 12, 5, 2, 2, 1]);
    // every surah's first ruku' starts at its first ayah, and the starts only go up
    for (let s = 1; s <= 114; s++) {
      expect(rukuStartAyah(s, 1)).toBe(1);
      for (let r = 2; r <= rukuCount(s); r++) expect(rukuStartAyah(s, r)).toBeGreaterThan(rukuStartAyah(s, r - 1));
    }
    expect(rukuStartAyah(2, 2)).toBe(8);
    expect(rukuStartAyah(2, 17)).toBe(142); // where the second juz begins
    expect(rukuStartAyah(18, 12)).toBe(102);
  });

  it('names quarters and ruku‘, and turns a place back into a count', () => {
    expect(placeLabel('quarter', 0)).toBe('Juz 1 · 1st quarter');
    expect(placeLabel('quarter', 9)).toBe('Juz 3 · 2nd quarter');
    expect(placeLabel('quarter', 119)).toBe('Juz 30 · 4th quarter');
    expect(placeLabel('quarter', 120)).toBe('Juz 1 · 1st quarter'); // a khatm: round again
    expect(placeLabel('ruku', 0)).toBe('Al-Fatihah · ruku‘ 1');
    expect(placeLabel('ruku', 1)).toBe('Al-Baqarah · ruku‘ 1');
    expect(placeLabel('ruku', 41)).toBe('Aal Imran · ruku‘ 1');
    expect(placeLabel('ruku', 557)).toBe('An-Nas · ruku‘ 1');
    expect(placeLabel('ruku', 558)).toBe('Al-Fatihah · ruku‘ 1');
    for (const by of ['quarter', 'ruku'] as const) for (const p of [0, 1, 7, 40, 41, 119, 300, 557]) if (by === 'ruku' || p < 120) expect(posOf(by, placeOf(by, p))).toBe(p);
  });

  it('describes what a day covers', () => {
    expect(rangeLabel('quarter', 9, 1)).toBe('Juz 3 · 2nd quarter');
    expect(rangeLabel('quarter', 8, 4)).toBe('Juz 3');
    expect(rangeLabel('quarter', 8, 8)).toBe('Juz 3 to 4');
    expect(rangeLabel('quarter', 8, 2)).toBe('Juz 3 · 1st to 2nd quarter');
    expect(rangeLabel('quarter', 11, 2)).toBe('Juz 3 · 4th quarter to Juz 4 · 1st quarter');
    expect(rangeLabel('ruku', 1, 2)).toBe('Al-Baqarah · ruku‘ 1 to 2');
    expect(rangeLabel('ruku', 40, 2)).toBe('Al-Baqarah · ruku‘ 40 to Aal Imran · ruku‘ 1');
  });

  it('suggests a tracker from the mamool’s unit', () => {
    expect(suggestTracker({ target: 1, unit: 'juz' })).toEqual({ by: 'quarter', pos: 0, step: 4 });
    expect(suggestTracker({ target: 0.25, unit: 'juz' })).toEqual({ by: 'quarter', pos: 0, step: 1 });
    expect(suggestTracker({ target: 2, unit: 'quarters' })).toEqual({ by: 'quarter', pos: 0, step: 2 });
    expect(suggestTracker({ target: 3, unit: 'ruku' })).toEqual({ by: 'ruku', pos: 0, step: 3 });
    expect(suggestTracker({ target: 5, unit: 'pages' })).toEqual({ by: 'quarter', pos: 0, step: 1 });
  });

  it('ignores a malformed tracker', () => {
    expect(trackerOf({ tracker: null })).toBeNull();
    expect(trackerOf({ tracker: { by: 'page' as never, pos: 0, step: 1 } })).toBeNull();
    expect(trackerOf({ tracker: { by: 'ruku', pos: -1, step: 1 } })).toBeNull();
    expect(trackerOf({ tracker: { by: 'ruku', pos: 1.5, step: 1 } })).toBeNull();
    expect(trackerOf({ tracker: { by: 'ruku', pos: 1, step: 0 } })).toBeNull();
  });
});

describe('moving the place as a day is logged', () => {
  const m = tracked({ by: 'quarter', pos: 9, step: 1 });

  it('done moves on by the day’s amount and notes what was read', () => {
    const next = withPlace(m, undefined, done);
    expect(next).toEqual({ ...done, q: { by: 'quarter', from: 9, n: 1 } });
    expect(placeDelta(m, undefined, next)).toBe(1);
  });

  it('“read something else” ticks it without moving', () => {
    const next = withPlace(m, undefined, done, true);
    expect(next).toEqual(done);
    expect(placeDelta(m, undefined, next)).toBe(0);
  });

  it('missed does not move; clearing a done day moves back', () => {
    expect(withPlace(m, undefined, { status: 'missed', amount: 0, target: 1 })?.q).toBeUndefined();
    const was = withPlace(m, undefined, done)!;
    const after = moved(m, 1);
    expect(after.tracker.pos).toBe(10);
    expect(placeDelta(after, was, null)).toBe(-1);
    // done -> missed gives it back too
    const missed = withPlace(after, was, { status: 'missed', amount: 0, target: 1 });
    expect(placeDelta(after, was, missed)).toBe(-1);
  });

  it('changing the same day re-reads from the same place (no drift)', () => {
    const four = tracked({ by: 'quarter', pos: 8, step: 4 });
    const half = withPlace(four, undefined, { status: 'partial', amount: 0.5, target: 1 })!;
    expect(half.q).toEqual({ by: 'quarter', from: 8, n: 2 });
    const after = moved(four, placeDelta(four, undefined, half));
    const full = withPlace(after, half, done)!;
    expect(full.q).toEqual({ by: 'quarter', from: 8, n: 4 });
    expect(placeDelta(after, half, full)).toBe(2);
    // ticking again something already done changes nothing
    const again = withPlace(moved(after, 2), full, done)!;
    expect(placeDelta(moved(after, 2), full, again)).toBe(0);
  });

  it('partly done moves by whole units only', () => {
    const t: QuranTracker = { by: 'ruku', pos: 0, step: 3 };
    expect(unitsRead(t, { status: 'partial', amount: 1, target: 3 })).toBe(1);
    expect(unitsRead(t, { status: 'partial', amount: 50, target: 100 })).toBe(1);
    expect(unitsRead(t, { status: 'partial', amount: 10, target: 100 })).toBe(0);
    expect(unitsRead(t, done)).toBe(3);
  });

  it('never goes below the start, and ignores a note counted the other way', () => {
    const start = tracked({ by: 'quarter', pos: 0, step: 1 });
    expect(placeDelta(start, { ...done, q: { by: 'quarter', from: 5, n: 1 } }, null)).toBe(0);
    expect(placeDelta(start, { ...done, q: { by: 'ruku', from: 5, n: 2 } }, null)).toBe(0);
    expect(withPlace(m, { ...done, q: { by: 'ruku', from: 5, n: 2 } }, done)?.q).toEqual({ by: 'quarter', from: 9, n: 1 });
  });

  it('an untracked mamool is left alone', () => {
    expect(withPlace({}, undefined, done)).toEqual(done);
    expect(placeDelta({}, undefined, { ...done, q: { by: 'quarter', from: 0, n: 1 } })).toBe(0);
  });
});

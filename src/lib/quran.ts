import type { LogEntry, Mamool, QuranTracker, TrackBy } from '../types';

/**
 * Keeping a student's place in the Quran, for a tilawat mamool that is read in order.
 *
 * Two ways of counting, as marked in the mushaf used in the madrassah:
 *  - quarters: each juz in four (start, rub', nisf, thalathah), 120 in all;
 *  - ruku': the 558 ruku' of the Indo-Pak mushaf, numbered within each surah.
 *
 * A place is a count of units read since the start of the Quran. It is never wrapped when
 * stored, so a khatm simply carries on from the beginning again.
 */

/** Where each ruku' of each surah begins (ayah numbers), surah by surah: 558 in all. */
const RUKU_STARTS: number[][] = '1;1,8,21,30,40,47,60,62,72,83,87,97,104,113,122,130,142,148,153,164,168,177,183,189,197,211,217,222,229,232,236,243,249,254,258,261,267,274,282,284;1,10,21,31,42,55,64,72,81,92,102,110,121,130,144,149,156,172,181,190;1,11,15,23,26,34,43,51,60,71,77,88,92,97,101,105,113,116,127,135,142,153,163,172;1,6,12,20,27,35,44,51,57,67,78,87,94,101,109,116;1,11,21,31,42,51,56,61,71,83,91,95,101,111,122,130,141,145,151,155;1,11,26,32,40,48,54,59,65,73,85,94,100,109,127,130,142,148,152,158,163,172,182,189;1,11,20,29,38,45,49,59,65,70;1,7,17,25,30,38,43,60,67,73,81,90,100,111,119,123;1,11,21,31,41,54,61,71,83,93,104;1,9,25,36,50,61,69,84,96,110;1,7,21,30,36,43,50,58,69,80,94,105;1,8,19,27,32,38;1,7,13,22,28,35,42;1,16,26,45,61,80;1,10,22,26,35,41,51,61,66,71,77,84,90,101,111,120;1,11,23,31,41,53,61,71,78,85,94,101;1,13,18,23,32,45,50,54,60,71,83,102;1,16,41,51,66,83;1,25,55,77,90,105,116,129;1,11,30,42,51,76,94;1,11,23,26,34,39,49,58,65,73;1,23,33,51,78,93;1,11,21,27,35,41,51,58,62;1,10,21,35,45,61;1,10,34,52,69,105,123,141,160,176,192;1,15,32,45,59,67,83;1,14,22,29,43,51,61,76,83;1,14,23,31,45,52,64;1,11,20,28,41,54;1,12,20,31;1,12,23;1,9,21,28,35,41,53,59,69;1,10,22,31,37,46;1,8,15,27,38;1,13,33,51,68;1,22,75,114,139;1,15,27,41,65;1,10,22,32,42,53,64,71;1,10,21,28,38,51,61,69,79;1,9,19,26,33,45;1,10,20,30,44;1,16,26,36,46,57,68;1,30,43;1,12,22,27;1,11,21,27;1,12,20,29;1,11,18,27;1,11;1,16,30;1,24,47;1,29;1,26,33;1,23,41;1,26,46;1,39,75;1,11,20,26;1,7,14;1,11,18;1,7;1,10;1,9;1,9;1,11;1,8;1,8;1,15;1,34;1,38;1,36;1,21;1,20;1,20;1,32;1,31;1,23;1,41;1,31;1,27;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1;1'
  .split(';')
  .map((s) => s.split(',').map(Number));

export const SURAH_NAMES: string[] =
  "Al-Fatihah|Al-Baqarah|Aal Imran|An-Nisa|Al-Ma'idah|Al-An'am|Al-A'raf|Al-Anfal|At-Tawbah|Yunus|Hud|Yusuf|Ar-Ra'd|Ibrahim|Al-Hijr|An-Nahl|Bani Isra'il|Al-Kahf|Maryam|Ta-Ha|Al-Anbiya|Al-Hajj|Al-Mu'minun|An-Nur|Al-Furqan|Ash-Shu'ara|An-Naml|Al-Qasas|Al-Ankabut|Ar-Rum|Luqman|As-Sajdah|Al-Ahzab|Saba|Fatir|Ya-Sin|As-Saffat|Sad|Az-Zumar|Al-Mu'min|Ha-Mim As-Sajdah|Ash-Shura|Az-Zukhruf|Ad-Dukhan|Al-Jathiyah|Al-Ahqaf|Muhammad|Al-Fath|Al-Hujurat|Qaf|Adh-Dhariyat|At-Tur|An-Najm|Al-Qamar|Ar-Rahman|Al-Waqi'ah|Al-Hadid|Al-Mujadalah|Al-Hashr|Al-Mumtahinah|As-Saff|Al-Jumu'ah|Al-Munafiqun|At-Taghabun|At-Talaq|At-Tahrim|Al-Mulk|Al-Qalam|Al-Haqqah|Al-Ma'arij|Nuh|Al-Jinn|Al-Muzzammil|Al-Muddaththir|Al-Qiyamah|Ad-Dahr|Al-Mursalat|An-Naba|An-Nazi'at|Abasa|At-Takwir|Al-Infitar|Al-Mutaffifin|Al-Inshiqaq|Al-Buruj|At-Tariq|Al-A'la|Al-Ghashiyah|Al-Fajr|Al-Balad|Ash-Shams|Al-Layl|Ad-Duha|Alam Nashrah|At-Tin|Al-Alaq|Al-Qadr|Al-Bayyinah|Az-Zilzal|Al-Adiyat|Al-Qari'ah|At-Takathur|Al-Asr|Al-Humazah|Al-Fil|Quraysh|Al-Ma'un|Al-Kawthar|Al-Kafirun|An-Nasr|Al-Lahab|Al-Ikhlas|Al-Falaq|An-Nas".split('|');

export const RUKU_TOTAL = RUKU_STARTS.reduce((n, s) => n + s.length, 0);
export const TOTAL: Record<TrackBy, number> = { quarter: 120, ruku: RUKU_TOTAL };
export const UNIT: Record<TrackBy, { one: string; many: string }> = {
  quarter: { one: 'quarter', many: 'quarters' },
  ruku: { one: 'ruku‘', many: 'ruku‘' },
};

/** How many ruku' come before each surah. */
const RUKU_BEFORE: number[] = [];
RUKU_STARTS.reduce((n, s, i) => ((RUKU_BEFORE[i] = n), n + s.length), 0);

export const rukuCount = (surah: number) => RUKU_STARTS[surah - 1]?.length ?? 0;
export const rukuStartAyah = (surah: number, ruku: number) => RUKU_STARTS[surah - 1]?.[ruku - 1] ?? 1;

const wrap = (by: TrackBy, pos: number) => ((Math.trunc(pos) % TOTAL[by]) + TOTAL[by]) % TOTAL[by];

export interface Place {
  /** quarter: the juz (1-30). ruku': the surah (1-114). */
  major: number;
  /** quarter: 1-4 within the juz. ruku': the ruku' within the surah. */
  minor: number;
}

export function placeOf(by: TrackBy, pos: number): Place {
  const p = wrap(by, pos);
  if (by === 'quarter') return { major: Math.floor(p / 4) + 1, minor: (p % 4) + 1 };
  let s = RUKU_BEFORE.length - 1;
  while (RUKU_BEFORE[s] > p) s--;
  return { major: s + 1, minor: p - RUKU_BEFORE[s] + 1 };
}

/** The place as a count from the start of the Quran (within one reading). */
export function posOf(by: TrackBy, place: Place): number {
  if (by === 'quarter') return (clamp(place.major, 1, 30) - 1) * 4 + clamp(place.minor, 1, 4) - 1;
  const s = clamp(place.major, 1, 114);
  return RUKU_BEFORE[s - 1] + clamp(place.minor, 1, rukuCount(s)) - 1;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.trunc(n) || lo));
const ORDINAL = ['1st', '2nd', '3rd', '4th'];

/** "Juz 3 · 2nd quarter" or "Al-Baqarah · ruku‘ 5". */
export function placeLabel(by: TrackBy, pos: number): string {
  const { major, minor } = placeOf(by, pos);
  return by === 'quarter' ? `Juz ${major} · ${ORDINAL[minor - 1]} quarter` : `${SURAH_NAMES[major - 1]} · ruku‘ ${minor}`;
}

/** What `n` units from `from` cover: one place, or "first to last". */
export function rangeLabel(by: TrackBy, from: number, n: number): string {
  if (n <= 1) return placeLabel(by, from);
  if (n >= TOTAL[by]) return 'The whole Quran';
  const a = placeOf(by, from);
  const b = placeOf(by, from + n - 1);
  if (by === 'quarter') {
    if (n % 4 === 0 && a.minor === 1) return a.major === b.major ? `Juz ${a.major}` : `Juz ${a.major} to ${b.major}`;
    if (a.major === b.major) return `Juz ${a.major} · ${ORDINAL[a.minor - 1]} to ${ORDINAL[b.minor - 1]} quarter`;
    return `${placeLabel(by, from)} to ${placeLabel(by, from + n - 1)}`;
  }
  if (a.major === b.major) return `${SURAH_NAMES[a.major - 1]} · ruku‘ ${a.minor} to ${b.minor}`;
  return `${placeLabel(by, from)} to ${placeLabel(by, from + n - 1)}`;
}

/** A tracker that can be trusted (the list is written by the student's own app, so check it). */
export function trackerOf(m: Pick<Mamool, 'tracker'>): QuranTracker | null {
  const t = m.tracker;
  if (!t || (t.by !== 'quarter' && t.by !== 'ruku')) return null;
  if (!Number.isInteger(t.pos) || t.pos < 0 || !Number.isInteger(t.step) || t.step < 1) return null;
  return t;
}

/** Does this mamool look like Quran recitation? (Only used to offer the tracker.) */
export function looksLikeQuran(m: Pick<Mamool, 'name' | 'unit'>): boolean {
  return /qur|kor|tila|tilā|juz|para|ruku|rukū|manzil|قرآن|قران|تلاو|پارہ|پاره|جزء|ركوع|رکوع/i.test(`${m.name} ${m.unit}`);
}

/** A sensible tracker for a mamool, from its unit: "1 juz" is four quarters a day, and so on. */
export function suggestTracker(m: Pick<Mamool, 'target' | 'unit'>): QuranTracker {
  const u = m.unit.toLowerCase();
  const t = Math.max(1, Math.round(m.target));
  if (/ruku|rukū|ركوع|رکوع/.test(u)) return { by: 'ruku', pos: 0, step: Math.min(t, RUKU_TOTAL) };
  if (/juz|para|sipara|پارہ|پاره|جزء/.test(u)) return { by: 'quarter', pos: 0, step: Math.min(Math.max(1, Math.round(m.target * 4)), 120) };
  if (/quarter|rub|pao|ربع|پاؤ/.test(u)) return { by: 'quarter', pos: 0, step: Math.min(t, 120) };
  return { by: 'quarter', pos: 0, step: 1 };
}

/** How far an entry moves the place: the day's full amount when done, a share of it when partly done. */
export function unitsRead(t: QuranTracker, e: Pick<LogEntry, 'status' | 'amount' | 'target'> | null | undefined): number {
  if (!e || e.status === 'missed') return 0;
  if (e.status === 'done') return t.step;
  const target = e.target > 0 ? e.target : 1;
  return Math.max(0, Math.min(t.step, Math.floor((t.step * e.amount) / target + 1e-9)));
}

/**
 * The entry to save for a tracked mamool, with what was read noted on it (`q`).
 * `was` is the day's entry so far: changing it re-reads from the same place, so ticking,
 * unticking and ticking again never drifts. `keepPlace`: it was something else that was read.
 */
export function withPlace(m: Pick<Mamool, 'tracker'>, was: LogEntry | undefined, next: LogEntry | null, keepPlace = false): LogEntry | null {
  if (!next) return null;
  const { q: _old, ...plain } = next;
  const t = trackerOf(m);
  if (!t || keepPlace) return plain;
  const n = unitsRead(t, plain);
  if (n <= 0) return plain;
  const from = was?.q && was.q.by === t.by ? was.q.from : t.pos;
  return { ...plain, q: { by: t.by, from, n } };
}

/** How far the tracker moves when a day's entry goes from `was` to `next` (never below the start). */
export function placeDelta(m: Pick<Mamool, 'tracker'>, was: LogEntry | undefined, next: LogEntry | null): number {
  const t = trackerOf(m);
  if (!t) return 0;
  const n = (e: LogEntry | null | undefined) => (e?.q && e.q.by === t.by && Number.isInteger(e.q.n) && e.q.n > 0 ? e.q.n : 0);
  return Math.max(-t.pos, n(next) - n(was)) + 0; // + 0: never -0
}

/** The mamool as it stands once a change has been saved (its place moved), for undoing that change. */
export function moved<M extends Pick<Mamool, 'tracker'>>(m: M, delta: number): M {
  const t = trackerOf(m);
  return t && delta ? { ...m, tracker: { ...t, pos: t.pos + delta } } : m;
}

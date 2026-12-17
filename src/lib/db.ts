import {
  collection,
  deleteField,
  doc,
  FieldPath,
  getDoc,
  getDocs,
  increment,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type CollectionReference,
  type WriteBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import type { AppSettings, ClassDoc, DayLog, LogEntry, Mamool, QuranTracker, SalahDay, SalahName, SalahStatus, TemplateItem, UserProfile } from '../types';
import { addDays, ADMIN_RECORDS_FROM, adminView, DEFAULT_TIMEZONE, utcOffsetMinutes } from './dates';
import { fire, track } from './sync';
import { noteWrite } from './unsynced';
import { sameMamoolName } from './names';
import { planClassMamoolaat } from './classMamool';
import { rollStatusOf } from './salah';
import { moved, placeDelta, withPlace } from './quran';

export { sameMamoolName };

export const DEFAULT_SETTINGS: AppSettings = {
  backfillDays: 2,
  weekStart: 1,
  timezone: DEFAULT_TIMEZONE,
  utcOffsetMinutes: 0,
  attentionThreshold: 60,
  attentionNoLogDays: 3,
  defaultReminderTime: '20:00',
  fajrReportTime: '08:00',
};

// ---------- refs ----------
export const userRef = (uid: string) => doc(db, 'users', uid);
export const usersCol = () => collection(db, 'users');
export const mamoolaatCol = (uid: string) => collection(db, 'users', uid, 'mamoolaat');
export const logsCol = (uid: string) => collection(db, 'users', uid, 'logs');
export const logRef = (uid: string, day: string) => doc(db, 'users', uid, 'logs', day);
export const commentsCol = (uid: string) => collection(db, 'users', uid, 'comments');
export const changesCol = (uid: string) => collection(db, 'users', uid, 'changes');
export const classesCol = () => collection(db, 'classes');
export const settingsRef = () => doc(db, 'settings', 'app');
export const auditCol = () => collection(db, 'auditLog');
export const nudgesCol = () => collection(db, 'nudges');
export const pushSubsCol = (uid: string) => collection(db, 'users', uid, 'pushSubs');
export const nudgeRef = (uid: string, day: string) => doc(db, 'nudges', `${uid}_${day}`);
export const salahCol = (uid: string) => collection(db, 'users', uid, 'salah');
export const salahRef = (uid: string, day: string) => doc(db, 'users', uid, 'salah', day);
export const fajrRollRef = (classId: string, day: string) => doc(db, 'classes', classId, 'fajrRoll', day);
export const rosterRef = (classId: string) => doc(db, 'classes', classId, 'meta', 'roster');
/** { name } of the class's Fajr monitor: readable only by the class, the monitor and the staff. */
export const monitorRef = (classId: string) => doc(db, 'classes', classId, 'meta', 'monitor');
/** { name } of the class's weekend salah representative: readable only by the class and the staff. */
export const weekendRepRef = (classId: string) => doc(db, 'classes', classId, 'meta', 'weekendRep');

/**
 * Someone else's logs or salah in [from, to] (or [from, to) with `toExclusive`), as the admin may
 * read them: by the `date` field, which the rules check, and never before ADMIN_RECORDS_FROM.
 * null when nothing in the range can be read.
 */
export function othersRecordsQuery(col: CollectionReference, from: string, to: string | null, toExclusive = false) {
  const f = from < ADMIN_RECORDS_FROM ? ADMIN_RECORDS_FROM : from;
  if (to !== null && (toExclusive ? to <= f : to < f)) return null;
  return to === null ? query(col, where('date', '>=', f)) : query(col, where('date', '>=', f), where('date', toExclusive ? '<' : '<=', to));
}

/** Admin: one student's salah in [from, to] (from ADMIN_RECORDS_FROM on). */
export function salahRangeQuery(uid: string, from: string, to: string) {
  return othersRecordsQuery(salahCol(uid), from, to);
}

/** Admin: one student's logs in [from, to] (from ADMIN_RECORDS_FROM on). */
export function logsRangeQuery(uid: string, from: string, to: string) {
  return othersRecordsQuery(logsCol(uid), from, to);
}

export interface Actor {
  uid: string;
  name: string;
}

function addAudit(batch: WriteBatch, actor: Actor, action: string, details: Record<string, unknown>) {
  batch.set(doc(auditCol()), {
    actorId: actor.uid,
    actorName: actor.name,
    action,
    details,
    createdAt: serverTimestamp(),
  });
}

// ---------- profile ----------
export function createPendingProfile(u: { uid: string; email: string; displayName: string | null; photoURL: string | null }) {
  return track(
    setDoc(userRef(u.uid), {
      name: u.displayName ?? null,
      email: u.email,
      photoURL: u.photoURL ?? null,
      role: 'student',
      status: 'pending',
      classId: null,
      requestedClassId: null,
      signupComplete: false,
      reminderEnabled: false,
      reminderTime: null,
      onboarded: false,
      createdAt: serverTimestamp(),
    }),
  );
}

/** New student: save the name they typed and the class they picked (still pending approval). */
export function completeSignup(uid: string, name: string, requestedClassId: string) {
  return track(
    updateDoc(userRef(uid), {
      name: name.trim().replace(/\s+/g, ' ').slice(0, 100),
      requestedClassId,
      signupComplete: true,
    }),
  );
}

export function updateOwnProfile(uid: string, data: Partial<Pick<UserProfile, 'name' | 'photoURL' | 'reminderEnabled' | 'reminderTime' | 'onboarded'>>) {
  fire(updateDoc(userRef(uid), data));
}

/** Record that the student opened the app (the admin sees "last seen"). Throttled by the caller. */
export function touchLastSeen(uid: string) {
  fire(updateDoc(userRef(uid), { lastSeenAt: serverTimestamp() }));
}

// ---------- logs ----------
/** Student writes clear any "edited by the teacher" stamp (the rules require it). */
const CLEAR_STAMP = { editedBy: deleteField(), editedByName: deleteField() };

/**
 * The stamp for a log write. Students clear it. The admin logging their OWN mamool
 * passes `self` (their Actor): the rules require every admin log write to carry the
 * admin's own `editedBy`, so it is stamped, but nothing is audited.
 */
function stamp(self?: Actor) {
  return self ? { editedBy: self.uid, editedByName: self.name.slice(0, 200) } : CLEAR_STAMP;
}

/**
 * Send a student's own write and remember it until the server answers, so the app can tell
 * them if it never arrives (see unsynced.ts). The admin's own log (`self`) isn't day-limited.
 */
function fireOwn(uid: string, kind: 'logs' | 'salah', day: string, ids: Record<string, unknown>, p: Promise<unknown>, self?: Actor) {
  if (!self) noteWrite(uid, kind, day, ids, p);
  fire(p);
}

/** One mamool's entry for a day going from `was` (what the day holds now) to `next` (null clears it). */
export interface EntryChange {
  m: Pick<Mamool, 'id' | 'tracker'>;
  was: LogEntry | undefined;
  next: LogEntry | null;
}

/**
 * Save a student's own entries for a day (or the admin's own, with `self`). A mamool that keeps
 * a place in the Quran is moved on (or back) by what the entry says was read, in the same write,
 * so the tick and the place can't part ways. Each `next` is saved as given: see withPlace().
 */
export function logEntries(uid: string, day: string, changes: EntryChange[], self?: Actor) {
  if (!changes.length) return;
  const entries: Record<string, unknown> = {};
  const ids: Record<string, unknown> = {};
  const batch = writeBatch(db);
  for (const { m, was, next } of changes) {
    // merge keeps fields that aren't named, so a place that no longer applies is removed by name
    entries[m.id] = next ? { ...next, q: next.q ?? deleteField() } : deleteField();
    ids[m.id] = next;
    const delta = placeDelta(m, was, next);
    if (delta) batch.update(doc(mamoolaatCol(uid), m.id), { 'tracker.pos': increment(delta), updatedBy: uid, updatedAt: serverTimestamp() });
  }
  batch.set(logRef(uid, day), { date: day, entries, updatedAt: serverTimestamp(), ...stamp(self) }, { merge: true });
  fireOwn(uid, 'logs', day, ids, batch.commit(), self);
}

/** The changes that put a day back as it was before `changes` were saved (for Undo). */
export function undoOf(changes: EntryChange[]): EntryChange[] {
  return changes.map(({ m, was, next }) => ({ m: moved(m, placeDelta(m, was, next)), was: next ?? undefined, next: was ?? null }));
}

/** Marking these (so far unlogged) mamoolaat done, each one's place in the Quran moving on. */
export function doneChanges(mamoolaat: Mamool[]): EntryChange[] {
  return mamoolaat.map((m) => ({ m, was: undefined, next: withPlace(m, undefined, { status: 'done', amount: m.target, target: m.target }) }));
}

/** Admin edits one entry of any student's log for ANY day. The log is stamped with who edited it, and audited. */
export function adminSaveEntry(uid: string, day: string, mamool: Pick<Mamool, 'id' | 'name'>, entry: LogEntry | null, actor: Actor) {
  const batch = writeBatch(db);
  batch.set(
    logRef(uid, day),
    {
      date: day,
      // the student's place in the Quran is theirs to keep: a note of what was read doesn't survive the teacher's edit
      entries: { [mamool.id]: entry ? { status: entry.status, amount: entry.amount, target: entry.target, q: deleteField() } : deleteField() },
      updatedAt: serverTimestamp(),
      editedBy: actor.uid,
      editedByName: actor.name.slice(0, 200),
    },
    { merge: true },
  );
  addAudit(batch, actor, 'log.edit', { studentId: uid, day, mamoolId: mamool.id, mamoolName: mamool.name, entry: entry ? { status: entry.status, amount: entry.amount, target: entry.target } : null });
  fire(batch.commit());
}

/** Admin deletes a student's whole log for one day. */
export function adminDeleteLog(uid: string, day: string, actor: Actor) {
  const batch = writeBatch(db);
  batch.delete(logRef(uid, day));
  addAudit(batch, actor, 'log.delete', { studentId: uid, day });
  fire(batch.commit());
}

// ---------- salah ----------
/** Who the Fajr roll entry belongs to: needed only when the student is in a class. */
export interface RollOwner {
  uid: string;
  name: string;
  classId: string | null;
}

/** The roll keeps only missed/prayed per student. Names come from the class roster, never from here. */
function rollPatch(owner: Pick<RollOwner, 'uid'>, status: SalahStatus | null) {
  return { r: { [owner.uid]: status ? { status: rollStatusOf(status) } : deleteField() } };
}

/**
 * Copy a student's own Fajr into their class's Fajr roll. Sent on its own, after the salah
 * record: the rules check it against that record, and if it is refused (the student was just
 * moved to another class and this phone hasn't heard yet) the salah record itself is still
 * saved. syncFajrRoll() below puts the roll right afterwards.
 */
function writeOwnRoll(owner: RollOwner, day: string, status: SalahStatus | null) {
  if (!owner.classId) return;
  fire(setDoc(fajrRollRef(owner.classId, day), rollPatch(owner, status), { merge: true }));
}

/** Save (or clear, with null) one salah. Fajr is also copied into the class's Fajr roll. */
export function saveSalah(owner: RollOwner, day: string, name: SalahName, status: SalahStatus | null) {
  fireOwn(
    owner.uid,
    'salah',
    day,
    { [name]: status },
    setDoc(salahRef(owner.uid, day), { date: day, entries: { [name]: status ?? deleteField() }, updatedAt: serverTimestamp(), ...CLEAR_STAMP }, { merge: true }),
  );
  if (name === 'fajr') writeOwnRoll(owner, day, status);
}

/**
 * Save several salah at once (e.g. "mark the rest as jamaat"); null clears one (used by Undo).
 * Fajr is also copied into the class's Fajr roll.
 */
export function saveSalahEntries(owner: RollOwner, day: string, entries: Partial<Record<SalahName, SalahStatus | null>>) {
  const e: Record<string, unknown> = {};
  const ids: Record<string, unknown> = {};
  for (const [n, st] of Object.entries(entries)) {
    e[n] = st ?? deleteField();
    ids[n] = st ?? null;
  }
  fireOwn(owner.uid, 'salah', day, ids, setDoc(salahRef(owner.uid, day), { date: day, entries: e, updatedAt: serverTimestamp(), ...CLEAR_STAMP }, { merge: true }));
  if ('fajr' in entries) writeOwnRoll(owner, day, entries.fajr ?? null);
}

/**
 * Put the student's Fajr for these (still editable) days into their CURRENT class's roll.
 * Run when the app opens and when their class changes, so a Fajr logged just before or
 * during a class move still reaches the right register.
 */
export function syncFajrRoll(owner: RollOwner, fajrByDay: Record<string, SalahStatus | undefined>) {
  for (const [day, status] of Object.entries(fajrByDay)) if (status) writeOwnRoll(owner, day, status);
}

/** Admin corrects a student's salah for any day: stamped and audited, and the Fajr roll follows. */
export function adminSaveSalah(student: RollOwner, day: string, name: SalahName, status: SalahStatus | null, actor: Actor) {
  const batch = writeBatch(db);
  batch.set(
    salahRef(student.uid, day),
    { date: day, entries: { [name]: status ?? deleteField() }, updatedAt: serverTimestamp(), editedBy: actor.uid, editedByName: actor.name.slice(0, 200) },
    { merge: true },
  );
  if (name === 'fajr' && student.classId) batch.set(fajrRollRef(student.classId, day), rollPatch(student, status), { merge: true });
  addAudit(batch, actor, 'salah.edit', { studentId: student.uid, day, salah: name, status });
  fire(batch.commit());
}

/**
 * Make one student the Fajr monitor of one or more classes (or nobody, with null). They need not
 * be in those classes. Each class's roster (names of its active students) is saved with it.
 * The monitor's name goes in meta/monitor, which only that class can read, not on the class
 * itself (class names are readable by people still waiting for approval).
 */
export function setFajrMonitor(
  targets: { cls: ClassDoc; roster: Record<string, string> }[],
  student: Pick<UserProfile, 'id' | 'name' | 'email'> | null,
  actor: Actor,
) {
  const batch = writeBatch(db);
  for (const { cls, roster } of targets) {
    batch.update(doc(classesCol(), cls.id), { fajrMonitorId: student?.id ?? null, fajrMonitorName: deleteField() });
    if (student) {
      batch.set(monitorRef(cls.id), { name: (student.name ?? student.email).slice(0, 200) });
      batch.set(rosterRef(cls.id), { names: roster });
    } else {
      batch.delete(monitorRef(cls.id));
    }
    addAudit(batch, actor, 'class.fajrMonitor', { classId: cls.id, className: cls.name, monitorId: student?.id ?? null, monitorName: student?.name ?? null });
  }
  return track(batch.commit());
}

/**
 * Make any active student a class's weekend salah representative (or nobody, with null). They
 * see the class's salah for Saturdays and Sundays, and nothing else. They need not be in the
 * class. Their name goes in meta/weekendRep and the class roster is saved with it.
 */
export function setWeekendRep(
  cls: ClassDoc,
  roster: Record<string, string>,
  student: Pick<UserProfile, 'id' | 'name' | 'email'> | null,
  actor: Actor,
) {
  const batch = writeBatch(db);
  batch.update(doc(classesCol(), cls.id), { weekendRepId: student?.id ?? null });
  if (student) {
    batch.set(weekendRepRef(cls.id), { name: (student.name ?? student.email).slice(0, 200) });
    batch.set(rosterRef(cls.id), { names: roster });
  } else {
    batch.delete(weekendRepRef(cls.id));
  }
  addAudit(batch, actor, 'class.weekendRep', { classId: cls.id, className: cls.name, repId: student?.id ?? null, repName: student?.name ?? null });
  return track(batch.commit());
}

/**
 * Older versions kept the monitor's name on the class document. Move any that are left to
 * meta/monitor (the Notifications job does the same). Safe to call on every load.
 */
export function moveMonitorNames(classes: ClassDoc[]) {
  const old = classes.filter((c) => typeof c.fajrMonitorName === 'string');
  if (!old.length) return;
  const batch = writeBatch(db);
  for (const c of old) {
    batch.update(doc(classesCol(), c.id), { fajrMonitorName: deleteField() });
    if (c.fajrMonitorId) batch.set(monitorRef(c.id), { name: String(c.fajrMonitorName).slice(0, 200) });
  }
  fire(batch.commit());
}

/** Keep a class's roster (names of its active students) in step; only written when it changed. */
export function syncRoster(classId: string, current: Record<string, string> | undefined, next: Record<string, string>) {
  const a = Object.entries(current ?? {}).sort().join('|');
  const b = Object.entries(next).sort().join('|');
  if (a !== b) fire(setDoc(rosterRef(classId), { names: next }));
}

// ---------- mamoolaat ----------
type MamoolInput = Pick<Mamool, 'name' | 'target' | 'unit'>;

function cleanInput(m: MamoolInput): MamoolInput {
  return { name: m.name.trim().slice(0, 120), target: Math.max(0.01, Number(m.target) || 1), unit: m.unit.trim().slice(0, 40) };
}

/**
 * Add a mamool. When the actor isn't the student (i.e. the admin), the change
 * is also recorded in users/{uid}/changes (visible to the student) and the audit log.
 */
export function addMamool(uid: string, input: MamoolInput, order: number, today: string, actor: Actor) {
  const batch = writeBatch(db);
  const ref = doc(mamoolaatCol(uid));
  const m = cleanInput(input);
  batch.set(ref, {
    ...m,
    active: true,
    order,
    createdBy: actor.uid,
    createdAt: serverTimestamp(),
    createdDate: today,
    removedDate: null,
    updatedBy: actor.uid,
    updatedAt: serverTimestamp(),
  });
  if (actor.uid !== uid) recordChange(batch, uid, actor, 'added', ref.id, m.name, null, m);
  fire(batch.commit());
  return ref.id;
}

export function updateMamool(uid: string, before: Mamool, input: MamoolInput, actor: Actor) {
  const batch = writeBatch(db);
  const m = cleanInput(input);
  batch.update(doc(mamoolaatCol(uid), before.id), { ...m, updatedBy: actor.uid, updatedAt: serverTimestamp() });
  if (actor.uid !== uid) {
    recordChange(batch, uid, actor, 'updated', before.id, m.name,
      { name: before.name, target: before.target, unit: before.unit }, m);
  }
  fire(batch.commit());
}

/** Soft-remove so history and past percentages stay correct. */
export function removeMamool(uid: string, m: Mamool, today: string, actor: Actor) {
  const batch = writeBatch(db);
  batch.update(doc(mamoolaatCol(uid), m.id), {
    active: false,
    // A class mamool removed by hand stays removed (the class doesn't put it back).
    ...(m.fromClass ? { optedOut: true } : {}),
    removedDate: today,
    updatedBy: actor.uid,
    updatedAt: serverTimestamp(),
  });
  if (actor.uid !== uid) {
    recordChange(batch, uid, actor, 'removed', m.id, m.name, { name: m.name, target: m.target, unit: m.unit }, null);
  }
  fire(batch.commit());
}

/** Permanently delete a mamool (the soft-remove above keeps history; this does not). */
export function deleteMamoolForever(uid: string, m: Mamool, actor: Actor) {
  const batch = writeBatch(db);
  batch.delete(doc(mamoolaatCol(uid), m.id));
  if (actor.uid !== uid) addAudit(batch, actor, 'mamool.delete', { studentId: uid, mamoolId: m.id, mamoolName: m.name });
  fire(batch.commit());
}

export function restoreMamool(uid: string, m: Mamool, today: string, actor: Actor) {
  const batch = writeBatch(db);
  // The days it spent removed must not count as missed, so remember them as a gap.
  const gaps = [...(m.gaps ?? [])];
  if (m.removedDate && m.removedDate < today) gaps.push({ from: m.removedDate, to: today });
  batch.update(doc(mamoolaatCol(uid), m.id), {
    active: true,
    removedDate: null,
    ...(m.optedOut ? { optedOut: null } : {}),
    gaps: gaps.slice(-50),
    updatedBy: actor.uid,
    updatedAt: serverTimestamp(),
  });
  if (actor.uid !== uid) recordChange(batch, uid, actor, 'added', m.id, m.name, null, { name: m.name, target: m.target, unit: m.unit });
  fire(batch.commit());
}

/** Start, change or (with null) stop keeping a place in the Quran for a mamool. Only its owner does this. */
export function setTracker(uid: string, mamoolId: string, tracker: QuranTracker | null) {
  const t = tracker && { by: tracker.by, pos: Math.max(0, Math.trunc(tracker.pos)), step: Math.max(1, Math.trunc(tracker.step)) };
  fire(updateDoc(doc(mamoolaatCol(uid), mamoolId), { tracker: t, updatedBy: uid, updatedAt: serverTimestamp() }));
}

export function reorderMamoolaat(uid: string, ordered: Mamool[], actor: Actor) {
  const batch = writeBatch(db);
  ordered.forEach((m, i) => {
    if (m.order !== i) batch.update(doc(mamoolaatCol(uid), m.id), { order: i, updatedBy: actor.uid, updatedAt: serverTimestamp() });
  });
  fire(batch.commit());
}

function recordChange(
  batch: WriteBatch,
  uid: string,
  actor: Actor,
  kind: 'added' | 'removed' | 'updated',
  mamoolId: string,
  mamoolName: string,
  before: MamoolInput | null,
  after: MamoolInput | null,
) {
  batch.set(doc(changesCol(uid)), {
    kind,
    mamoolId,
    mamoolName,
    before,
    after,
    actorId: actor.uid,
    actorName: actor.name,
    createdAt: serverTimestamp(),
    seenAt: null,
  });
  addAudit(batch, actor, `mamool.${kind}`, { studentId: uid, mamoolId, mamoolName, before, after });
}

// ---------- comments & changes (student side) ----------
export function markCommentRead(uid: string, commentId: string) {
  fire(updateDoc(doc(commentsCol(uid), commentId), { readAt: serverTimestamp() }));
}

export function markChangeSeen(uid: string, changeId: string) {
  fire(updateDoc(doc(changesCol(uid), changeId), { seenAt: serverTimestamp() }));
}

/** Remove from the student's inbox (marks it read/seen too). Undo with `unhideInboxItem`. */
export function hideInboxItem(uid: string, kind: 'comment' | 'change', id: string, alreadyRead: boolean) {
  const col = kind === 'comment' ? commentsCol(uid) : changesCol(uid);
  const data: Record<string, unknown> = { hiddenAt: serverTimestamp() };
  if (!alreadyRead) data[kind === 'comment' ? 'readAt' : 'seenAt'] = serverTimestamp();
  fire(updateDoc(doc(col, id), data));
}

export function unhideInboxItem(uid: string, kind: 'comment' | 'change', id: string) {
  fire(updateDoc(doc(kind === 'comment' ? commentsCol(uid) : changesCol(uid), id), { hiddenAt: null }));
}

// ---------- comments (admin side) ----------
/** Leave a note on the student's home page; with `push`, also send it to their phone (next notifications run). */
export function addComment(uid: string, text: string, actor: Actor, push = false) {
  const batch = writeBatch(db);
  if (push) {
    batch.set(doc(collection(db, 'pushMessages')), {
      uid,
      text: text.trim().slice(0, 300),
      actorId: actor.uid,
      actorName: actor.name.slice(0, 200),
      createdAt: serverTimestamp(),
    });
  }
  batch.set(doc(commentsCol(uid)), {
    text: text.trim().slice(0, 4000),
    authorId: actor.uid,
    authorName: actor.name,
    createdAt: serverTimestamp(),
    readAt: null,
  });
  addAudit(batch, actor, 'comment.add', { studentId: uid, ...(push ? { push: true } : {}) });
  fire(batch.commit());
}

export function deleteComment(uid: string, commentId: string, actor: Actor) {
  const batch = writeBatch(db);
  batch.delete(doc(commentsCol(uid), commentId));
  addAudit(batch, actor, 'comment.delete', { studentId: uid, commentId });
  fire(batch.commit());
}

export function deleteChange(uid: string, changeId: string, actor: Actor) {
  const batch = writeBatch(db);
  batch.delete(doc(changesCol(uid), changeId));
  addAudit(batch, actor, 'change.delete', { studentId: uid, changeId });
  fire(batch.commit());
}

// ---------- nudges ----------
/**
 * Ask the reminder function to push "please log today" to these students now.
 * One nudge per student per day (the doc id makes a second one fail, so nobody is spammed).
 */
export async function sendNudges(uids: string[], day: string, actor: Actor) {
  for (let i = 0; i < uids.length; i += 200) {
    const batch = writeBatch(db);
    uids.slice(i, i + 200).forEach((uid) =>
      batch.set(nudgeRef(uid, day), { uid, day, actorId: actor.uid, actorName: actor.name.slice(0, 200), createdAt: serverTimestamp() }),
    );
    addAudit(batch, actor, 'nudge.send', { day, count: Math.min(200, uids.length - i), studentIds: uids.slice(i, i + 200) });
    await track(batch.commit());
  }
}

// ---------- classes ----------
export function createClass(name: string, actor: Actor) {
  const batch = writeBatch(db);
  const ref = doc(classesCol());
  batch.set(ref, { name: name.trim().slice(0, 100) });
  addAudit(batch, actor, 'class.create', { classId: ref.id, name });
  fire(batch.commit());
  return ref.id;
}

export function renameClass(classId: string, name: string, actor: Actor) {
  const batch = writeBatch(db);
  batch.update(doc(classesCol(), classId), { name: name.trim().slice(0, 100) });
  addAudit(batch, actor, 'class.rename', { classId, name });
  fire(batch.commit());
}

/**
 * Delete a class. Everyone still in it is first moved to `moveTo` (or left without a class
 * when null), and pending sign-ups that asked for it are sent back to pick another class.
 * The class itself is deleted last, so a failure part-way never loses students.
 */
export async function deleteClass(classId: string, actor: Actor, members: UserProfile[] = [], moveTo: string | null = null) {
  const affected = members.filter((u) => u.classId === classId || u.requestedClassId === classId);
  const ops = affected.map((u) => {
    const patch: Record<string, unknown> = {};
    if (u.classId === classId) patch.classId = moveTo;
    if (u.requestedClassId === classId) {
      patch.requestedClassId = null;
      if (u.status === 'pending') patch.signupComplete = false;
    }
    return { u, patch };
  });
  for (let i = 0; i < ops.length; i += 200) {
    const batch = writeBatch(db);
    ops.slice(i, i + 200).forEach(({ u, patch }) => {
      batch.update(userRef(u.id), patch);
      addAudit(batch, actor, 'user.move', { userId: u.id, classId: moveTo, reason: 'class deleted' });
    });
    await track(batch.commit());
  }
  const batch = writeBatch(db);
  batch.delete(doc(classesCol(), classId));
  addAudit(batch, actor, 'class.delete', { classId, movedTo: moveTo, studentsMoved: ops.length });
  await track(batch.commit());
}

// ---------- class templates ----------
export function saveClassTemplate(classId: string, template: TemplateItem[], actor: Actor) {
  const batch = writeBatch(db);
  const clean = template.slice(0, 50).map((t) => cleanInput(t));
  batch.update(doc(classesCol(), classId), { template: clean });
  addAudit(batch, actor, 'class.template', { classId, template: clean });
  return track(batch.commit());
}

/**
 * Bring one student's class mamoolaat in step with their class (see planClassMamoolaat):
 * the class's list is added or updated, other classes' are removed, personal ones are kept.
 * The student's own app runs this whenever it opens; the admin runs it straight away when they
 * change a class's list or move someone, so it shows at once. Returns the number of changes.
 */
export function syncClassMamoolaat(uid: string, existing: Mamool[], cls: Pick<ClassDoc, 'id' | 'template'> | null, today: string, actor: Actor) {
  const ops = planClassMamoolaat(existing, cls?.template ?? null, cls?.id ?? null, uid, today);
  if (!ops.length) return { count: 0, done: Promise.resolve() };
  const batch = writeBatch(db);
  const byAdmin = actor.uid !== uid;
  for (const op of ops) {
    if (op.kind === 'add') {
      const ref = doc(mamoolaatCol(uid), op.id);
      const m = cleanInput(op.input);
      batch.set(ref, {
        ...m,
        active: true,
        order: op.order,
        fromClass: cls!.id,
        classItem: m,
        createdBy: actor.uid,
        createdAt: serverTimestamp(),
        createdDate: today,
        removedDate: null,
        updatedBy: actor.uid,
        updatedAt: serverTimestamp(),
      });
      if (byAdmin) recordChange(batch, uid, actor, 'added', op.id, m.name, null, m);
    } else if (op.kind === 'update') {
      batch.update(doc(mamoolaatCol(uid), op.m.id), { ...op.patch, updatedBy: actor.uid, updatedAt: serverTimestamp() });
      const after = { name: op.patch.name ?? op.m.name, target: op.patch.target ?? op.m.target, unit: op.patch.unit ?? op.m.unit };
      const changed = op.restored || after.name !== op.m.name || after.target !== op.m.target || after.unit !== op.m.unit;
      if (byAdmin && changed)
        recordChange(batch, uid, actor, op.restored ? 'added' : 'updated', op.m.id, after.name, op.restored ? null : { name: op.m.name, target: op.m.target, unit: op.m.unit }, after);
    } else {
      batch.update(doc(mamoolaatCol(uid), op.m.id), { active: false, removedDate: today, updatedBy: actor.uid, updatedAt: serverTimestamp() });
      if (byAdmin) recordChange(batch, uid, actor, 'removed', op.m.id, op.m.name, { name: op.m.name, target: op.m.target, unit: op.m.unit }, null);
    }
  }
  return { count: ops.length, done: track(batch.commit()).then(() => undefined) };
}

/** The admin's side of the above, for several students: reads each one's list first. */
export async function syncClassMamoolaatFor(uids: string[], cls: Pick<ClassDoc, 'id' | 'template'> | null, today: string, actor: Actor) {
  let changed = 0;
  for (const uid of uids) {
    const snap = await getDocs(mamoolaatCol(uid));
    const existing = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Mamool);
    const r = syncClassMamoolaat(uid, existing, cls, today, actor);
    changed += r.count;
    await r.done;
  }
  return changed;
}

// ---------- one-off reads for exports ----------
/** Mamoolaat + logs in [from, to] for several students, read once (for CSV exports). */
export async function fetchStudentsRange(uids: string[], from: string, to: string) {
  const out = new Map<string, { mamoolaat: Mamool[]; logs: Map<string, DayLog>; salah: Map<string, SalahDay> }>();
  await Promise.all(
    uids.map(async (uid) => {
      const lq = logsRangeQuery(uid, from, to);
      const sq = salahRangeQuery(uid, from, to);
      const [m, l, sl] = await Promise.all([getDocs(mamoolaatCol(uid)), lq ? getDocs(lq) : null, sq ? getDocs(sq) : null]);
      out.set(uid, {
        mamoolaat: adminView(m.docs.map((d) => ({ id: d.id, ...d.data() }) as Mamool)),
        logs: new Map((l?.docs ?? []).map((d) => [d.id, { id: d.id, ...d.data() } as DayLog])),
        salah: new Map((sl?.docs ?? []).map((d) => [d.id, { id: d.id, ...d.data() } as SalahDay])),
      });
    }),
  );
  return out;
}

// ---------- user management (admin) ----------
function adminUserUpdate(uid: string, data: Record<string, unknown>, actor: Actor, action: string, details: Record<string, unknown> = {}) {
  const batch = writeBatch(db);
  batch.update(userRef(uid), data);
  addAudit(batch, actor, action, { userId: uid, ...details });
  return track(batch.commit());
}

export const approveUser = (uid: string, classId: string, actor: Actor) =>
  adminUserUpdate(uid, { status: 'active', classId }, actor, 'user.approve', { classId });
export const rejectUser = (uid: string, actor: Actor) => adminUserUpdate(uid, { status: 'rejected', classId: null }, actor, 'user.reject');
export const deactivateUser = (uid: string, actor: Actor) => adminUserUpdate(uid, { status: 'inactive' }, actor, 'user.deactivate');
export const reactivateUser = (uid: string, actor: Actor) => adminUserUpdate(uid, { status: 'active' }, actor, 'user.reactivate');
export const moveUser = (uid: string, classId: string, actor: Actor) => adminUserUpdate(uid, { classId }, actor, 'user.move', { classId });
export const renameUser = (uid: string, name: string, actor: Actor) =>
  adminUserUpdate(uid, { name: name.trim().replace(/\s+/g, ' ').slice(0, 100) }, actor, 'user.rename', { name });
/**
 * Make an approved user a limited admin ("assistant"), or an ordinary student again. A limited
 * admin manages students, classes and settings but can't see anyone's mamoolaat, logs or salah.
 * Only the admin can do this (the rules check it).
 */
export const setAssistant = (uid: string, on: boolean, actor: Actor) =>
  adminUserUpdate(uid, on ? { role: 'assistant', status: 'active', classId: null } : { role: 'student' }, actor, on ? 'user.assistant' : 'user.unassistant');
/** Put someone back to waiting-for-approval (they keep their data; classId is cleared). */
export const setPending = (uid: string, actor: Actor) => adminUserUpdate(uid, { status: 'pending', classId: null }, actor, 'user.pending');

export type BulkAction =
  | { kind: 'approve'; classId: string }
  | { kind: 'move'; classId: string }
  | { kind: 'deactivate' }
  | { kind: 'reactivate' };

/** Apply one action to several users, chunked into batches (each user = 1 update + 1 audit entry). */
export async function bulkUpdateUsers(uids: string[], action: BulkAction, actor: Actor) {
  const patch: Record<string, unknown> =
    action.kind === 'approve' ? { status: 'active', classId: action.classId }
    : action.kind === 'move' ? { classId: action.classId }
    : action.kind === 'deactivate' ? { status: 'inactive' }
    : { status: 'active' };
  for (let i = 0; i < uids.length; i += 200) {
    const batch = writeBatch(db);
    uids.slice(i, i + 200).forEach((uid) => {
      batch.update(userRef(uid), patch);
      addAudit(batch, actor, `user.${action.kind}`, { userId: uid, bulk: true, ...('classId' in action ? { classId: action.classId } : {}) });
    });
    await track(batch.commit());
  }
}

/** Delete a student and ALL their data (mamoolaat, logs, salah, comments, changes, devices, nudges, Fajr roll entries). Must be online. */
export async function deleteStudent(uid: string, actor: Actor, name: string) {
  const subs = ['mamoolaat', 'logs', 'salah', 'comments', 'changes', 'fcmTokens', 'pushSubs'];
  const failed: string[] = [];
  // Delete every sub-collection; keep going if one fails so we never leave a half-deleted student,
  // and only remove the profile once everything else is gone (so a retry can finish the job).
  // Logs and salah before ADMIN_RECORDS_FROM can't be read by the admin, only deleted: those are
  // removed day by day (deleting a day that has nothing is harmless), from the account's start.
  const profileSnap = await getDoc(userRef(uid)).catch(() => null);
  const created = (profileSnap?.get('createdAt') as { toDate?: () => Date } | undefined)?.toDate?.();
  const start = created ? new Date(created.getTime() - 2 * 86_400_000).toISOString().slice(0, 10) : '2025-01-01';
  const hiddenDays: string[] = [];
  for (let d = start < '2025-01-01' ? '2025-01-01' : start; d < ADMIN_RECORDS_FROM; d = addDays(d, 1)) hiddenDays.push(d);
  for (const sub of subs) {
    try {
      const col = collection(db, 'users', uid, sub);
      const hidden = sub === 'logs' || sub === 'salah';
      const snap = await getDocs(hidden ? othersRecordsQuery(col, ADMIN_RECORDS_FROM, null)! : col);
      const refs = [...snap.docs.map((d) => d.ref), ...(hidden ? hiddenDays.map((d) => doc(col, d)) : [])];
      for (let i = 0; i < refs.length; i += 400) {
        const batch = writeBatch(db);
        refs.slice(i, i + 400).forEach((r) => batch.delete(r));
        await track(batch.commit());
      }
    } catch (e) {
      failed.push(`${sub}: ${(e as Error).message}`);
    }
  }
  try {
    const nudges = await getDocs(query(nudgesCol(), where('uid', '==', uid)));
    for (let i = 0; i < nudges.docs.length; i += 400) {
      const batch = writeBatch(db);
      nudges.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await track(batch.commit());
    }
  } catch (e) {
    failed.push(`nudges: ${(e as Error).message}`);
  }
  // Their Fajr entries in every class's Fajr roll, and their name on class rosters.
  try {
    const classes = await getDocs(classesCol());
    for (const c of classes.docs) {
      const rolls = await getDocs(
        query(collection(db, 'classes', c.id, 'fajrRoll'), where(new FieldPath('r', uid, 'status'), 'in', ['missed', 'prayed', 'takbir', 'jamaat', 'qadha'])),
      );
      for (let i = 0; i < rolls.docs.length; i += 400) {
        const batch = writeBatch(db);
        rolls.docs.slice(i, i + 400).forEach((d) => batch.update(d.ref, new FieldPath('r', uid), deleteField()));
        await track(batch.commit());
      }
      const roster = await getDoc(rosterRef(c.id));
      if (roster.exists() && roster.get(new FieldPath('names', uid)) !== undefined) {
        await track(updateDoc(rosterRef(c.id), new FieldPath('names', uid), deleteField()));
      }
    }
  } catch (e) {
    failed.push(`Fajr roll: ${(e as Error).message}`);
  }
  if (failed.length) throw new Error(`Could not delete everything (${failed.join('; ')}). The student was NOT removed; try again.`);
  const batch = writeBatch(db);
  batch.delete(userRef(uid));
  addAudit(batch, actor, 'user.delete', { userId: uid, name });
  await track(batch.commit());
}

/**
 * Hand the admin role to another approved user. Done in ONE batch so the
 * security rules can verify there is exactly one admin afterwards.
 * The old admin becomes an inactive student and loses all access.
 */
export async function transferAdmin(me: Actor, target: UserProfile) {
  const batch = writeBatch(db);
  batch.update(userRef(target.id), { role: 'admin', status: 'active', classId: null });
  batch.update(userRef(me.uid), { role: 'student', status: 'inactive', classId: null, handedOverTo: target.id });
  addAudit(batch, me, 'admin.transfer', { from: me.uid, to: target.id, toName: target.name });
  await track(batch.commit());
}

// ---------- settings ----------
export function normalizeSettings(s: Partial<AppSettings> | null | undefined): AppSettings {
  const v = { ...DEFAULT_SETTINGS, ...(s ?? {}) };
  return {
    backfillDays: Math.max(0, Math.min(30, Math.round(Number(v.backfillDays)))),
    weekStart: Math.max(0, Math.min(6, Math.round(Number(v.weekStart)))),
    timezone: String(v.timezone || DEFAULT_TIMEZONE),
    utcOffsetMinutes: Math.round(Number(v.utcOffsetMinutes) || 0),
    attentionThreshold: Math.max(0, Math.min(100, Number(v.attentionThreshold))),
    attentionNoLogDays: Math.max(1, Math.min(60, Math.round(Number(v.attentionNoLogDays)))),
    defaultReminderTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(v.defaultReminderTime) ? v.defaultReminderTime : '20:00',
    fajrReportTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(v.fajrReportTime) ? v.fajrReportTime : '08:00',
  };
}

export function saveSettings(s: AppSettings, actor: Actor) {
  const batch = writeBatch(db);
  const n = normalizeSettings(s);
  const data: AppSettings = { ...n, utcOffsetMinutes: utcOffsetMinutes(n.timezone) };
  batch.set(settingsRef(), data);
  addAudit(batch, actor, 'settings.update', { ...data });
  return track(batch.commit());
}

/** Keep the rules' UTC offset in step with the timezone (e.g. DST changes). */
export function refreshOffsetIfNeeded(s: AppSettings | null) {
  if (!s) return;
  const n = normalizeSettings(s);
  const off = utcOffsetMinutes(n.timezone);
  if (off !== s.utcOffsetMinutes) fire(setDoc(settingsRef(), { ...n, utcOffsetMinutes: off }));
}

/** The kinds of audit entry a limited admin may read. Keep in step with assistantAuditAction() in firestore.rules. */
export const ASSISTANT_AUDIT_ACTIONS = [
  'user.approve', 'user.reject', 'user.deactivate', 'user.reactivate', 'user.move', 'user.rename',
  'user.pending', 'user.delete', 'user.assistant', 'user.unassistant',
  'class.create', 'class.rename', 'class.delete', 'class.template', 'class.fajrMonitor',
  'class.weekendRep', 'comment.add', 'comment.delete', 'nudge.send', 'settings.update', 'admin.transfer',
];

export function auditQuery(limited = false) {
  return limited
    ? query(auditCol(), where('action', 'in', ASSISTANT_AUDIT_ACTIONS), orderBy('createdAt', 'desc'))
    : query(auditCol(), orderBy('createdAt', 'desc'));
}

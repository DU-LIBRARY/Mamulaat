/**
 * Firestore Security Rules tests. Run with:  npm run test:rules
 * (starts the Firestore emulator via `firebase emulators:exec`).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  FieldPath,
  getDoc,
  getDocs,
  increment,
  serverTimestamp,
  setDoc,
  updateDoc,
  query,
  where,
  writeBatch,
  Timestamp,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';

let env: RulesTestEnvironment;

const ADMIN = 'admin-uid';
const TEACHER = 'teacher-uid';
const A = 'student-a';
const B = 'student-b';
const PENDING = 'pending-uid';
const INACTIVE = 'inactive-uid';

function ymd(d: Date) {
  return d.toISOString().slice(0, 10);
}
const today = ymd(new Date());
// The admin sees students' logs and salah from this day on only (firestore.rules adminRecordsFrom).
const CUT = '2026-11-24';
const BEFORE = '2026-11-23';
/** The admin's way to list someone's logs/salah: filtered on `date`, from the cut-off. */
const fromCut = (f: ReturnType<typeof db>, path: string) => query(collection(f, path), where('date', '>=', CUT));
const daysAgo = (n: number) => ymd(new Date(Date.now() - n * 86400000));
const tomorrow = ymd(new Date(Date.now() + 86400000 * 2));

function profile(role: string, status: string, extra: Record<string, unknown> = {}) {
  return {
    name: role,
    email: `${role}@example.com`,
    photoURL: null,
    role,
    status,
    classId: status === 'active' && role === 'student' ? 'class-1' : null,
    reminderEnabled: false,
    reminderTime: null,
    onboarded: true,
    createdAt: Timestamp.now(),
    ...extra,
  };
}

function db(uid: string | null, email?: string) {
  return uid
    ? env.authenticatedContext(uid, { email: email ?? `${uid}@example.com` }).firestore()
    : env.unauthenticatedContext().firestore();
}

function logDoc(day: string) {
  return { date: day, entries: { m1: { status: 'done', amount: 1, target: 1 } }, updatedAt: serverTimestamp() };
}

beforeAll(async () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080';
  const [h, p] = host.split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-mamulaat',
    firestore: {
      rules: readFileSync(resolve(__dirname, '../../firestore.rules'), 'utf8'),
      host: h,
      port: Number(p),
    },
  });
});

afterAll(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const f = ctx.firestore();
    await setDoc(doc(f, 'settings/app'), {
      backfillDays: 2,
      weekStart: 1,
      timezone: 'UTC',
      utcOffsetMinutes: 0,
      attentionThreshold: 60,
      attentionNoLogDays: 3,
      defaultReminderTime: '20:00',
    });
    await setDoc(doc(f, 'classes/class-1'), { name: 'Class 1' });
    await setDoc(doc(f, 'classes/class-2'), { name: 'Class 2' });
    await setDoc(doc(f, `users/${ADMIN}`), profile('admin', 'active'));
    await setDoc(doc(f, `users/${TEACHER}`), profile('student', 'active', { name: 'Teacher' }));
    await setDoc(doc(f, `users/${A}`), profile('student', 'active'));
    await setDoc(doc(f, `users/${B}`), profile('student', 'active'));
    await setDoc(doc(f, `users/${PENDING}`), profile('student', 'pending'));
    await setDoc(doc(f, `users/${INACTIVE}`), profile('student', 'inactive'));
    for (const uid of [A, B]) {
      await setDoc(doc(f, `users/${uid}/mamoolaat/m1`), {
        name: 'Quran', target: 1, unit: 'juz', active: true, order: 0,
        createdBy: uid, createdAt: Timestamp.now(), createdDate: daysAgo(10),
        removedDate: null, updatedBy: uid, updatedAt: Timestamp.now(),
      });
      await setDoc(doc(f, `users/${uid}/logs/${daysAgo(1)}`), {
        date: daysAgo(1), entries: {}, updatedAt: Timestamp.now(),
      });
      await setDoc(doc(f, `users/${uid}/comments/c1`), {
        text: 'Well done', authorId: ADMIN, authorName: 'Admin', createdAt: Timestamp.now(), readAt: null,
      });
    }
  });
});

describe('student isolation', () => {
  it('student A can read their own data', async () => {
    const f = db(A);
    await assertSucceeds(getDoc(doc(f, `users/${A}`)));
    await assertSucceeds(getDocs(collection(f, `users/${A}/mamoolaat`)));
    await assertSucceeds(getDocs(collection(f, `users/${A}/logs`)));
    await assertSucceeds(getDocs(collection(f, `users/${A}/comments`)));
  });

  it("student A cannot read student B's profile, mamoolaat, logs or comments", async () => {
    const f = db(A);
    await assertFails(getDoc(doc(f, `users/${B}`)));
    await assertFails(getDocs(collection(f, `users/${B}/mamoolaat`)));
    await assertFails(getDoc(doc(f, `users/${B}/logs/${daysAgo(1)}`)));
    await assertFails(getDocs(collection(f, `users/${B}/logs`)));
    await assertFails(getDocs(collection(f, `users/${B}/comments`)));
    await assertFails(getDocs(collection(f, `users/${B}/salah`)));
  });

  it('student cannot list all users', async () => {
    await assertFails(getDocs(collection(db(A), 'users')));
  });

  it("student A cannot write into student B's data", async () => {
    const f = db(A);
    await assertFails(setDoc(doc(f, `users/${B}/logs/${today}`), logDoc(today)));
    await assertFails(updateDoc(doc(f, `users/${B}/mamoolaat/m1`), { name: 'hacked' }));
  });

  it('student cannot read the audit log', async () => {
    await assertFails(getDocs(collection(db(A), 'auditLog')));
  });

  it('signed-in users can read class names (so new students can pick one); anonymous users cannot', async () => {
    await assertSucceeds(getDocs(collection(db(A), 'classes')));
    await assertSucceeds(getDocs(collection(db(PENDING), 'classes')));
    await assertFails(getDocs(collection(db(null), 'classes')));
  });

  it('unauthenticated users can read nothing', async () => {
    const f = db(null);
    await assertFails(getDoc(doc(f, `users/${A}`)));
    await assertFails(getDoc(doc(f, 'settings/app')));
  });
});

describe('privilege escalation', () => {
  it('student cannot make themselves admin', async () => {
    await assertFails(updateDoc(doc(db(A), `users/${A}`), { role: 'admin' }));
  });

  it('student cannot change their own status or class', async () => {
    await assertFails(updateDoc(doc(db(A), `users/${A}`), { status: 'inactive' }));
    await assertFails(updateDoc(doc(db(A), `users/${A}`), { classId: 'class-2' }));
  });

  it('student can change reminder settings', async () => {
    await assertSucceeds(
      updateDoc(doc(db(A), `users/${A}`), { reminderEnabled: true, reminderTime: '21:15' }),
    );
    await assertFails(updateDoc(doc(db(A), `users/${A}`), { reminderTime: '25:99' }));
  });

  it('pending user cannot approve themselves', async () => {
    await assertFails(updateDoc(doc(db(PENDING), `users/${PENDING}`), { status: 'active' }));
    await assertFails(
      updateDoc(doc(db(PENDING), `users/${PENDING}`), { status: 'active', classId: 'class-1' }),
    );
  });

  it('new sign-ups can only create a pending student profile for themselves', async () => {
    const f = db('newbie', 'newbie@example.com');
    const base = {
      name: 'New', email: 'newbie@example.com', photoURL: null, classId: null,
      reminderEnabled: false, reminderTime: null, onboarded: false, createdAt: serverTimestamp(),
    };
    await assertFails(setDoc(doc(f, 'users/newbie'), { ...base, role: 'admin', status: 'active' }));
    await assertFails(setDoc(doc(f, 'users/newbie'), { ...base, role: 'student', status: 'active' }));
    await assertFails(setDoc(doc(f, 'users/someone-else'), { ...base, role: 'student', status: 'pending' }));
    await assertFails(
      setDoc(doc(f, 'users/newbie'), { ...base, email: 'spoof@example.com', role: 'student', status: 'pending' }),
    );
    await assertSucceeds(setDoc(doc(f, 'users/newbie'), { ...base, role: 'student', status: 'pending' }));
  });

  it('student cannot write comments, but can mark them read', async () => {
    const f = db(A);
    await assertFails(
      setDoc(doc(f, `users/${A}/comments/c2`), {
        text: 'fake', authorId: A, authorName: 'A', createdAt: serverTimestamp(), readAt: null,
      }),
    );
    await assertFails(updateDoc(doc(f, `users/${A}/comments/c1`), { text: 'edited' }));
    await assertSucceeds(updateDoc(doc(f, `users/${A}/comments/c1`), { readAt: serverTimestamp() }));
  });

  it('student can remove a comment or change from their inbox (and undo), but not delete it outright', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `users/${A}/changes/ch2`), { kind: 'added', actorId: ADMIN, createdAt: Timestamp.now(), seenAt: null });
    });
    const f = db(A);
    await assertSucceeds(updateDoc(doc(f, `users/${A}/comments/c1`), { hiddenAt: serverTimestamp(), readAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(doc(f, `users/${A}/comments/c1`), { hiddenAt: null }));
    await assertSucceeds(updateDoc(doc(f, `users/${A}/changes/ch2`), { hiddenAt: serverTimestamp(), seenAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(f, `users/${A}/comments/c1`), { hiddenAt: Timestamp.fromMillis(0) }));
    await assertFails(updateDoc(doc(f, `users/${A}/comments/c1`), { hiddenAt: serverTimestamp(), text: 'edited' }));
    await assertFails(deleteDoc(doc(f, `users/${A}/comments/c1`)));
    await assertFails(updateDoc(doc(db(B), `users/${A}/comments/c1`), { hiddenAt: serverTimestamp() }));
  });

  it('student cannot change settings or classes, or write the audit log', async () => {
    const f = db(A);
    await assertFails(updateDoc(doc(f, 'settings/app'), { backfillDays: 30 }));
    await assertFails(setDoc(doc(f, 'classes/x'), { name: 'X' }));
    await assertFails(
      setDoc(doc(f, 'auditLog/x'), { actorId: A, action: 'x', details: {}, createdAt: serverTimestamp() }),
    );
  });

  it('admin cannot simply create a second admin', async () => {
    await assertFails(updateDoc(doc(db(ADMIN), `users/${TEACHER}`), { role: 'admin' }));
  });

  it('admin cannot demote themselves without handing over', async () => {
    await assertFails(updateDoc(doc(db(ADMIN), `users/${ADMIN}`), { role: 'student' }));
    await assertFails(updateDoc(doc(db(ADMIN), `users/${ADMIN}`), { status: 'inactive' }));
  });
});

describe('sign-up: name and requested class', () => {
  it('a pending user can set their name and request an existing class', async () => {
    const f = db(PENDING);
    await assertSucceeds(
      updateDoc(doc(f, `users/${PENDING}`), { name: 'Aisha Rahman', requestedClassId: 'class-2', signupComplete: true }),
    );
  });

  it('requesting a class that does not exist is rejected', async () => {
    await assertFails(updateDoc(doc(db(PENDING), `users/${PENDING}`), { requestedClassId: 'made-up', signupComplete: true }));
  });

  it('a blank name is rejected', async () => {
    await assertFails(updateDoc(doc(db(PENDING), `users/${PENDING}`), { name: '   ' }));
  });

  it('requesting a class does not put the student in it', async () => {
    const f = db(PENDING);
    await assertSucceeds(updateDoc(doc(f, `users/${PENDING}`), { requestedClassId: 'class-1', signupComplete: true }));
    await assertFails(updateDoc(doc(f, `users/${PENDING}`), { classId: 'class-1' }));
    await assertFails(updateDoc(doc(f, `users/${PENDING}`), { status: 'active', classId: 'class-1' }));
    await assertFails(getDocs(collection(f, `users/${PENDING}/mamoolaat`)));
  });

  it('an active student cannot rename themselves or change the request fields', async () => {
    const f = db(A);
    await assertFails(updateDoc(doc(f, `users/${A}`), { name: 'New Name' }));
    await assertFails(updateDoc(doc(f, `users/${A}`), { requestedClassId: 'class-2' }));
  });

  it('a new profile cannot arrive already signed-up or with a requested class', async () => {
    const f = db('newbie2', 'newbie2@example.com');
    const base = {
      name: 'N', email: 'newbie2@example.com', photoURL: null, classId: null, role: 'student', status: 'pending',
      reminderEnabled: false, reminderTime: null, onboarded: false, createdAt: serverTimestamp(),
    };
    await assertFails(setDoc(doc(f, 'users/newbie2'), { ...base, requestedClassId: 'class-1' }));
    await assertFails(setDoc(doc(f, 'users/newbie2'), { ...base, signupComplete: true }));
    await assertSucceeds(setDoc(doc(f, 'users/newbie2'), { ...base, requestedClassId: null, signupComplete: false }));
  });

  it('the admin can approve using the requested class', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), `users/${PENDING}`), { requestedClassId: 'class-2', signupComplete: true });
    });
    await assertSucceeds(updateDoc(doc(db(ADMIN), `users/${PENDING}`), { status: 'active', classId: 'class-2' }));
  });
});

describe('pending and inactive users', () => {
  for (const uid of [PENDING, INACTIVE]) {
    it(`${uid} can read only their own basic profile`, async () => {
      const f = db(uid);
      await assertSucceeds(getDoc(doc(f, `users/${uid}`)));
      await assertFails(getDoc(doc(f, 'settings/app')));
      await assertFails(getDocs(collection(f, `users/${uid}/mamoolaat`)));
      await assertFails(getDocs(collection(f, `users/${uid}/logs`)));
      await assertFails(getDoc(doc(f, `users/${A}`)));
    });

    it(`${uid} cannot write mamoolaat, logs or reminders`, async () => {
      const f = db(uid);
      await assertFails(setDoc(doc(f, `users/${uid}/logs/${today}`), logDoc(today)));
      await assertFails(
        setDoc(doc(f, `users/${uid}/mamoolaat/x`), {
          name: 'X', target: 1, unit: '', active: true, order: 0, createdBy: uid,
          createdAt: serverTimestamp(), createdDate: today, removedDate: null,
          updatedBy: uid, updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(updateDoc(doc(f, `users/${uid}`), { reminderEnabled: true }));
      // the name is typed while signing up; after that only the teacher changes it
      if (uid === PENDING) await assertSucceeds(updateDoc(doc(f, `users/${uid}`), { name: 'Updated name' }));
      else await assertFails(updateDoc(doc(f, `users/${uid}`), { name: 'Updated name' }));
    });
  }
});

describe('a place in the Quran on a mamool', () => {
  const touch = (uid: string) => ({ updatedBy: uid, updatedAt: serverTimestamp() });
  it('a student keeps, moves and drops their own place; only a well-formed one is accepted', async () => {
    const f = db(A);
    const ref = doc(f, `users/${A}/mamoolaat/m1`);
    await assertSucceeds(updateDoc(ref, { tracker: { by: 'quarter', pos: 9, step: 1 }, ...touch(A) }));
    await assertSucceeds(updateDoc(ref, { tracker: { by: 'ruku', pos: 557, step: 2 }, ...touch(A) }));
    await assertFails(updateDoc(ref, { tracker: { by: 'page', pos: 0, step: 1 }, ...touch(A) }));
    await assertFails(updateDoc(ref, { tracker: { by: 'quarter', pos: -1, step: 1 }, ...touch(A) }));
    await assertFails(updateDoc(ref, { tracker: { by: 'quarter', pos: 1.5, step: 1 }, ...touch(A) }));
    await assertFails(updateDoc(ref, { tracker: { by: 'quarter', pos: 0, step: 0 }, ...touch(A) }));
    await assertFails(updateDoc(ref, { tracker: { by: 'quarter', pos: 0 }, ...touch(A) }));
    await assertFails(updateDoc(ref, { tracker: { by: 'quarter', pos: 0, step: 1, extra: true }, ...touch(A) }));
    await assertFails(updateDoc(ref, { tracker: 'juz 3', ...touch(A) }));
    await assertSucceeds(updateDoc(ref, { tracker: null, ...touch(A) }));
    await assertFails(updateDoc(doc(f, `users/${B}/mamoolaat/m1`), { tracker: { by: 'quarter', pos: 0, step: 1 }, ...touch(A) }));
  });

  it('ticking the day and moving the place go through together, as the app writes them', async () => {
    const f = db(A);
    const ref = doc(f, `users/${A}/mamoolaat/m1`);
    await updateDoc(ref, { tracker: { by: 'quarter', pos: 9, step: 1 }, ...touch(A) });
    const tick = (day: string, delta: number, entry: unknown) => {
      const b = writeBatch(f);
      b.update(ref, { 'tracker.pos': increment(delta), ...touch(A) });
      b.set(doc(f, `users/${A}/logs/${day}`), { date: day, entries: { m1: entry }, updatedAt: serverTimestamp(), editedBy: deleteField(), editedByName: deleteField() }, { merge: true });
      return b.commit();
    };
    await assertSucceeds(tick(today, 1, { status: 'done', amount: 1, target: 1, q: { by: 'quarter', from: 9, n: 1 } }));
    await assertSucceeds(tick(today, -1, deleteField()));
    // below the start is refused, and so is the tick that came with it
    await assertFails(tick(today, -10, { status: 'done', amount: 1, target: 1, q: deleteField() }));
    // a locked day is refused, and the place stays where it was
    await assertFails(tick(daysAgo(30), 1, { status: 'done', amount: 1, target: 1, q: { by: 'quarter', from: 9, n: 1 } }));
    let pos = -1;
    await env.withSecurityRulesDisabled(async (ctx) => {
      pos = (await getDoc(doc(ctx.firestore(), `users/${A}/mamoolaat/m1`))).data()?.tracker?.pos;
    });
    if (pos !== 9) throw new Error(`place should still be 9, got ${pos}`);
  });
});

describe('class mamoolaat', () => {
  it('a student may keep a fromClass marker on their own mamool; nothing else is accepted for it', async () => {
    const f = db(A);
    const base = { name: 'Tasbeeh', target: 100, unit: '', active: true, order: 0, createdBy: A, createdAt: serverTimestamp(), createdDate: daysAgo(0), removedDate: null, updatedBy: A, updatedAt: serverTimestamp() };
    await assertSucceeds(setDoc(doc(f, `users/${A}/mamoolaat/cls_class-1_x`), { ...base, fromClass: 'class-1', classItem: { name: 'Tasbeeh', target: 100, unit: '' } }));
    await assertSucceeds(updateDoc(doc(f, `users/${A}/mamoolaat/cls_class-1_x`), { target: 300, updatedBy: A, updatedAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(doc(f, `users/${A}/mamoolaat/cls_class-1_x`), { active: false, removedDate: daysAgo(0), updatedBy: A, updatedAt: serverTimestamp() }));
    await assertFails(setDoc(doc(f, `users/${A}/mamoolaat/bad`), { ...base, fromClass: 42 }));
    await assertFails(setDoc(doc(f, `users/${A}/mamoolaat/bad2`), { ...base, classItem: { name: 'x', extra: 1 } }));
  });
});

describe('locked days', () => {
  it('student can log today and within the backfill window', async () => {
    const f = db(A);
    await assertSucceeds(setDoc(doc(f, `users/${A}/logs/${today}`), logDoc(today)));
    await assertSucceeds(setDoc(doc(f, `users/${A}/logs/${daysAgo(1)}`), logDoc(daysAgo(1))));
    await assertSucceeds(setDoc(doc(f, `users/${A}/logs/${daysAgo(2)}`), logDoc(daysAgo(2))));
  });

  it('student cannot edit days older than the backfill window', async () => {
    const f = db(A);
    await assertFails(setDoc(doc(f, `users/${A}/logs/${daysAgo(4)}`), logDoc(daysAgo(4))));
    await assertFails(setDoc(doc(f, `users/${A}/logs/${daysAgo(30)}`), logDoc(daysAgo(30))));
  });

  it('student cannot log future days', async () => {
    await assertFails(setDoc(doc(db(A), `users/${A}/logs/${tomorrow}`), logDoc(tomorrow)));
  });

  it('the window follows the admin setting', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), 'settings/app'), { backfillDays: 0 });
    });
    const f = db(A);
    await assertSucceeds(setDoc(doc(f, `users/${A}/logs/${today}`), logDoc(today)));
    await assertFails(setDoc(doc(f, `users/${A}/logs/${daysAgo(2)}`), logDoc(daysAgo(2))));
  });

  it('log ids must be dates and match the date field', async () => {
    const f = db(A);
    await assertFails(setDoc(doc(f, `users/${A}/logs/not-a-date`), logDoc('not-a-date')));
    await assertFails(setDoc(doc(f, `users/${A}/logs/${today}`), logDoc(daysAgo(1))));
  });

  it('a student cannot stamp their log as edited by someone else', async () => {
    const f = db(A);
    await assertFails(setDoc(doc(f, `users/${A}/logs/${today}`), { ...logDoc(today), editedBy: ADMIN }));
    await assertFails(setDoc(doc(f, `users/${A}/logs/${today}`), { ...logDoc(today), editedBy: A, editedByName: 'x' }));
  });

  it('a student write must clear an earlier admin stamp', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `users/${A}/logs/${today}`), { ...logDoc(today), updatedAt: Timestamp.now(), editedBy: ADMIN });
    });
    const f = db(A);
    // keeping the stamp (plain merge write) is refused; removing it with deleteField works
    await assertFails(setDoc(doc(f, `users/${A}/logs/${today}`), { date: today, entries: {}, updatedAt: serverTimestamp() }, { merge: true }));
    await assertSucceeds(
      setDoc(doc(f, `users/${A}/logs/${today}`), { date: today, entries: {}, updatedAt: serverTimestamp(), editedBy: deleteField(), editedByName: deleteField() }, { merge: true }),
    );
  });
});

describe('admin edits student logs (any day)', () => {
  const adminLog = (day: string, extra: Record<string, unknown> = {}) => ({ ...logDoc(day), editedBy: ADMIN, editedByName: 'Admin', ...extra });

  it('admin can write today, a locked day and an old day, stamped with their uid', async () => {
    const f = db(ADMIN);
    await assertSucceeds(setDoc(doc(f, `users/${A}/logs/${today}`), adminLog(today)));
    await assertSucceeds(setDoc(doc(f, `users/${A}/logs/${CUT}`), adminLog(CUT))); // locked, but from the cut-off
    // before the cut-off the admin can't write (or read) a student's days
    await assertFails(setDoc(doc(f, `users/${A}/logs/${BEFORE}`), adminLog(BEFORE)));
    await assertFails(setDoc(doc(f, `users/${A}/logs/${daysAgo(400)}`), adminLog(daysAgo(400))));
  });

  it('admin log must carry their own uid as editedBy', async () => {
    const f = db(ADMIN);
    await assertFails(setDoc(doc(f, `users/${A}/logs/${daysAgo(30)}`), logDoc(daysAgo(30))));
    await assertFails(setDoc(doc(f, `users/${A}/logs/${daysAgo(30)}`), adminLog(daysAgo(30), { editedBy: A })));
  });

  it('admin log still has to be a valid log', async () => {
    const f = db(ADMIN);
    await assertFails(setDoc(doc(f, `users/${A}/logs/not-a-date`), adminLog('not-a-date')));
    await assertFails(setDoc(doc(f, `users/${A}/logs/${today}`), adminLog(daysAgo(1))));
    await assertFails(setDoc(doc(f, `users/${A}/logs/${today}`), adminLog(today, { extra: 1 })));
  });

  it('admin cannot create logs for a user that does not exist', async () => {
    await assertFails(setDoc(doc(db(ADMIN), `users/ghost/logs/${today}`), adminLog(today)));
  });

  it('students cannot write another student\'s log (admin edit is admin-only)', async () => {
    await assertFails(setDoc(doc(db(A), `users/${B}/logs/${daysAgo(30)}`), adminLog(daysAgo(30), { editedBy: A })));
    await assertFails(setDoc(doc(db(B), `users/${B}/logs/${daysAgo(30)}`), adminLog(daysAgo(30), { editedBy: B })));
  });

  it('a former admin (after handover) cannot edit logs', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `users/${TEACHER}`), profile('admin', 'active'));
      await setDoc(doc(ctx.firestore(), `users/${ADMIN}`), profile('student', 'inactive', { handedOverTo: TEACHER }));
    });
    await assertFails(setDoc(doc(db(ADMIN), `users/${A}/logs/${daysAgo(30)}`), adminLog(daysAgo(30))));
  });
});

describe("admin's own mamool", () => {
  it('admin can add their own mamool and log it (stamped as themselves, merge write like the app)', async () => {
    const f = db(ADMIN);
    await assertSucceeds(
      setDoc(doc(f, `users/${ADMIN}/mamoolaat/mine`), {
        name: 'Quran', target: 1, unit: 'juz', active: true, order: 0,
        createdBy: ADMIN, createdAt: serverTimestamp(), createdDate: today,
        removedDate: null, updatedBy: ADMIN, updatedAt: serverTimestamp(),
      }),
    );
    await assertSucceeds(
      setDoc(
        doc(f, `users/${ADMIN}/logs/${today}`),
        { date: today, entries: { mine: { status: 'done', amount: 1, target: 1 } }, updatedAt: serverTimestamp(), editedBy: ADMIN, editedByName: 'Admin' },
        { merge: true },
      ),
    );
  });

  it('a student-style (unstamped) write from the admin is still refused', async () => {
    await assertFails(setDoc(doc(db(ADMIN), `users/${ADMIN}/logs/${today}`), logDoc(today)));
  });
});

describe('admin edits profiles and classes', () => {
  it('admin can rename, move, deactivate and put a student back to pending', async () => {
    const f = db(ADMIN);
    await assertSucceeds(updateDoc(doc(f, `users/${A}`), { name: 'New Name' }));
    await assertSucceeds(updateDoc(doc(f, `users/${A}`), { classId: 'class-2' }));
    await assertSucceeds(updateDoc(doc(f, `users/${A}`), { status: 'inactive' }));
    await assertSucceeds(updateDoc(doc(f, `users/${A}`), { status: 'pending', classId: null }));
  });

  it('admin cannot set an empty/huge name, a missing class, or change email/other fields', async () => {
    const f = db(ADMIN);
    await assertFails(updateDoc(doc(f, `users/${A}`), { name: '   ' }));
    await assertFails(updateDoc(doc(f, `users/${A}`), { name: 'x'.repeat(101) }));
    await assertFails(updateDoc(doc(f, `users/${A}`), { classId: 'no-such-class' }));
    await assertFails(updateDoc(doc(f, `users/${A}`), { email: 'other@example.com' }));
    await assertFails(updateDoc(doc(f, `users/${A}`), { reminderEnabled: true }));
  });

  it('students cannot rename-by-admin, move or change another student', async () => {
    await assertFails(updateDoc(doc(db(A), `users/${B}`), { name: 'Hacked' }));
    await assertFails(updateDoc(doc(db(A), `users/${A}`), { classId: 'class-2' }));
    await assertFails(updateDoc(doc(db(A), `users/${A}`), { status: 'pending' }));
  });

  it('admin can rename and delete classes; students cannot', async () => {
    await assertSucceeds(updateDoc(doc(db(ADMIN), 'classes/class-1'), { name: 'Renamed' }));
    await assertFails(updateDoc(doc(db(A), 'classes/class-1'), { name: 'Renamed' }));
    await assertFails(deleteDoc(doc(db(A), 'classes/class-1')));
    await assertSucceeds(deleteDoc(doc(db(ADMIN), 'classes/class-2')));
  });

  it('moving students out of a class and deleting it works as one batch', async () => {
    const f = db(ADMIN);
    const b = writeBatch(f);
    b.update(doc(f, `users/${A}`), { classId: 'class-2' });
    b.update(doc(f, `users/${B}`), { classId: 'class-2' });
    b.delete(doc(f, 'classes/class-1'));
    await assertSucceeds(b.commit());
  });
});

describe('admin deletes records outright', () => {
  it('admin can hard-delete a mamool, a log, a comment and a change record; students cannot delete others\'', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `users/${A}/changes/ch1`), { kind: 'added', actorId: ADMIN, createdAt: Timestamp.now(), seenAt: null });
    });
    const f = db(ADMIN);
    await assertSucceeds(deleteDoc(doc(f, `users/${A}/changes/ch1`)));
    await assertSucceeds(deleteDoc(doc(f, `users/${A}/comments/c1`)));
    await assertSucceeds(deleteDoc(doc(f, `users/${A}/logs/${daysAgo(1)}`)));
    await assertSucceeds(deleteDoc(doc(f, `users/${A}/mamoolaat/m1`)));
    await assertFails(deleteDoc(doc(db(A), `users/${B}/mamoolaat/m1`)));
    await assertFails(deleteDoc(doc(db(A), `users/${B}/comments/c1`)));
    await assertFails(deleteDoc(doc(db(A), `users/${A}/comments/c1`)));
  });
});

describe('mamool order', () => {
  it('must be a number', async () => {
    await assertSucceeds(updateDoc(doc(db(A), `users/${A}/mamoolaat/m1`), { order: 3, updatedBy: A, updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(db(A), `users/${A}/mamoolaat/m1`), { order: 'first', updatedBy: A, updatedAt: serverTimestamp() }));
  });
});

describe('restoring a removed mamool keeps a gap', () => {
  it('a student can save the gap list on restore', async () => {
    const f = db(A);
    await assertSucceeds(
      updateDoc(doc(f, `users/${A}/mamoolaat/m1`), {
        active: true, removedDate: null, gaps: [{ from: daysAgo(5), to: daysAgo(2) }], updatedBy: A, updatedAt: serverTimestamp(),
      }),
    );
  });
});

describe('admin', () => {
  it('admin can read every student and their data', async () => {
    const f = db(ADMIN);
    await assertSucceeds(getDocs(collection(f, 'users')));
    await assertSucceeds(getDocs(fromCut(f, `users/${B}/logs`)));
    await assertSucceeds(getDocs(collection(f, `users/${B}/mamoolaat`)));
  });

  it("admin can't see a student's logs or salah before the cut-off; the student still can", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const g = ctx.firestore();
      await setDoc(doc(g, `users/${B}/logs/${BEFORE}`), { date: BEFORE, entries: {}, updatedAt: Timestamp.now() });
      await setDoc(doc(g, `users/${B}/salah/${BEFORE}`), { date: BEFORE, entries: { fajr: 'jamaat' }, updatedAt: Timestamp.now() });
      await setDoc(doc(g, `users/${B}/salah/${CUT}`), { date: CUT, entries: { fajr: 'jamaat' }, updatedAt: Timestamp.now() });
      await setDoc(doc(g, `classes/class-1/fajrRoll/${BEFORE}`), { r: { [B]: { status: 'prayed' } } });
    });
    const f = db(ADMIN);
    await assertFails(getDoc(doc(f, `users/${B}/logs/${BEFORE}`)));
    await assertFails(getDoc(doc(f, `users/${B}/salah/${BEFORE}`)));
    await assertFails(getDocs(collection(f, `users/${B}/logs`)));
    await assertFails(getDocs(collection(f, `users/${B}/salah`)));
    await assertFails(getDocs(query(collection(f, `users/${B}/salah`), where('date', '>=', '2026-01-01'))));
    await assertFails(getDoc(doc(f, `classes/class-1/fajrRoll/${BEFORE}`)));
    await assertSucceeds(getDoc(doc(f, `users/${B}/salah/${CUT}`)));
    await assertSucceeds(getDocs(fromCut(f, `users/${B}/salah`)));
    // the student themselves: everything, as before
    await assertSucceeds(getDoc(doc(db(B), `users/${B}/logs/${BEFORE}`)));
    await assertSucceeds(getDocs(collection(db(B), `users/${B}/salah`)));
    // the admin's own records are theirs: no cut-off
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), `users/${ADMIN}/logs/${BEFORE}`), { date: BEFORE, entries: {}, updatedAt: Timestamp.now() }));
    await assertSucceeds(getDoc(doc(f, `users/${ADMIN}/logs/${BEFORE}`)));
    // deleting a student still works: old days can be deleted without being read
    await assertSucceeds(deleteDoc(doc(f, `users/${B}/logs/${BEFORE}`)));
  });

  it('admin can approve, assign, comment and edit mamoolaat', async () => {
    const f = db(ADMIN);
    await assertSucceeds(updateDoc(doc(f, `users/${PENDING}`), { status: 'active', classId: 'class-1' }));
    await assertSucceeds(
      setDoc(doc(f, `users/${A}/comments/c9`), {
        text: 'Keep going', authorId: ADMIN, authorName: 'Admin', createdAt: serverTimestamp(), readAt: null,
      }),
    );
    await assertSucceeds(
      updateDoc(doc(f, `users/${A}/mamoolaat/m1`), {
        target: 2, updatedBy: ADMIN, updatedAt: serverTimestamp(),
      }),
    );
    await assertSucceeds(
      setDoc(doc(f, 'auditLog/a1'), { actorId: ADMIN, action: 'test', details: {}, createdAt: serverTimestamp() }),
    );
  });

  it('audit log is append-only', async () => {
    const f = db(ADMIN);
    await assertSucceeds(
      setDoc(doc(f, 'auditLog/a1'), { actorId: ADMIN, action: 'test', details: {}, createdAt: serverTimestamp() }),
    );
    await assertFails(updateDoc(doc(f, 'auditLog/a1'), { action: 'changed' }));
    await assertFails(deleteDoc(doc(f, 'auditLog/a1')));
  });

  it('admin can delete a student and their data', async () => {
    const f = db(ADMIN);
    await assertSucceeds(deleteDoc(doc(f, `users/${B}/logs/${daysAgo(1)}`)));
    await assertSucceeds(deleteDoc(doc(f, `users/${B}/mamoolaat/m1`)));
    await assertSucceeds(deleteDoc(doc(f, `users/${B}/comments/c1`)));
    await assertSucceeds(deleteDoc(doc(f, `users/${B}`)));
  });
});

describe('admin deleting a student (full control)', () => {
  const SUBS = ['mamoolaat', 'logs', 'comments', 'changes', 'fcmTokens', 'pushSubs'];

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const f = ctx.firestore();
      await setDoc(doc(f, `users/${B}/fcmTokens/tok1`), { createdAt: Timestamp.now(), lastSeen: Timestamp.now(), userAgent: 'x' });
      await setDoc(doc(f, `users/${B}/changes/ch1`), {
        kind: 'added', mamoolId: 'm1', mamoolName: 'Quran', before: null, after: null,
        actorId: ADMIN, actorName: 'Admin', createdAt: Timestamp.now(), seenAt: null,
      });
    });
  });

  // Logs (and salah) are listed from the cut-off; older days are deleted by id without reading them.
  const listOf = (f: ReturnType<typeof db>, sub: string) => (sub === 'logs' ? fromCut(f, `users/${B}/${sub}`) : collection(f, `users/${B}/${sub}`));

  it('admin can list every sub-collection of a student (needed to delete them)', async () => {
    const f = db(ADMIN);
    for (const sub of SUBS) await assertSucceeds(getDocs(listOf(f, sub)));
  });

  it('admin can delete an active student and ALL their data, then the profile', async () => {
    const f = db(ADMIN);
    for (const sub of SUBS) {
      const snap = await assertSucceeds(getDocs(listOf(f, sub)));
      for (const d of snap.docs) await assertSucceeds(deleteDoc(d.ref));
    }
    await assertSucceeds(deleteDoc(doc(f, `users/${B}/logs/${daysAgo(1)}`))); // (may be before the cut-off)
    await assertSucceeds(deleteDoc(doc(f, `users/${B}`)));
    await env.withSecurityRulesDisabled(async (ctx) => {
      for (const sub of SUBS) {
        const left = await getDocs(collection(ctx.firestore(), `users/${B}/${sub}`));
        if (!left.empty) throw new Error(`${sub} not fully deleted`);
      }
    });
  });

  it('admin can delete pending, inactive and rejected users too', async () => {
    const f = db(ADMIN);
    await assertSucceeds(deleteDoc(doc(f, `users/${PENDING}`)));
    await assertSucceeds(deleteDoc(doc(f, `users/${INACTIVE}`)));
  });

  it('a user can store their own push subscription, with only the expected fields', async () => {
    const sub = { endpoint: 'https://push.example/abc', p256dh: 'k', auth: 'a', createdAt: Timestamp.now(), lastSeen: Timestamp.now(), userAgent: 'x' };
    await assertSucceeds(setDoc(doc(db(A), `users/${A}/pushSubs/s1`), sub));
    await assertSucceeds(setDoc(doc(db(PENDING), `users/${PENDING}/pushSubs/s1`), sub));
    await assertFails(setDoc(doc(db(A), `users/${A}/pushSubs/s2`), { ...sub, extra: 1 }));
    // the notifications job reads these as times: anything else is refused
    await assertFails(setDoc(doc(db(A), `users/${A}/pushSubs/s4`), { ...sub, lastSeen: 'yesterday' }));
    await assertFails(setDoc(doc(db(A), `users/${A}/pushSubs/s5`), { ...sub, createdAt: 5 }));
    await assertSucceeds(setDoc(doc(db(A), `users/${A}/pushSubs/s6`), { ...sub, createdAt: serverTimestamp(), lastSeen: serverTimestamp() }));
    await assertFails(setDoc(doc(db(A), `users/${A}/pushSubs/s3`), { ...sub, endpoint: 'http://insecure' }));
    await assertFails(setDoc(doc(db(A), `users/${B}/pushSubs/s1`), sub));
    await assertFails(getDocs(collection(db(B), `users/${A}/pushSubs`)));
    await assertSucceeds(getDocs(collection(db(ADMIN), `users/${A}/pushSubs`)));
  });

  it("a student still cannot read another student's device tokens", async () => {
    await assertFails(getDocs(collection(db(A), `users/${B}/fcmTokens`)));
    await assertFails(deleteDoc(doc(db(A), `users/${B}/fcmTokens/tok1`)));
  });
});

describe('admin handover', () => {
  async function handover() {
    const f = db(ADMIN);
    const batch = writeBatch(f);
    batch.update(doc(f, `users/${TEACHER}`), { role: 'admin', status: 'active', classId: null });
    batch.update(doc(f, `users/${ADMIN}`), { role: 'student', status: 'inactive', handedOverTo: TEACHER });
    batch.set(doc(f, 'auditLog/handover'), {
      actorId: ADMIN, action: 'transferAdmin', details: { to: TEACHER }, createdAt: serverTimestamp(),
    });
    await batch.commit();
  }

  it('handover moves the role atomically', async () => {
    await assertSucceeds(handover());
    const t = await getDoc(doc(db(TEACHER), `users/${TEACHER}`));
    if (t.data()?.role !== 'admin') throw new Error('teacher should be admin');
  });

  it('handover to a pending user is rejected', async () => {
    const f = db(ADMIN);
    const batch = writeBatch(f);
    batch.update(doc(f, `users/${PENDING}`), { role: 'admin' });
    batch.update(doc(f, `users/${ADMIN}`), { role: 'student', status: 'inactive', handedOverTo: PENDING });
    await assertFails(batch.commit());
  });

  it('the old admin loses all access to student data after handover', async () => {
    await handover();
    const f = db(ADMIN);
    await assertFails(getDocs(collection(f, 'users')));
    await assertFails(getDoc(doc(f, `users/${A}`)));
    await assertFails(getDocs(collection(f, `users/${A}/logs`)));
    await assertFails(getDocs(collection(f, `users/${A}/mamoolaat`)));
    await assertFails(getDocs(collection(f, 'auditLog')));
    await assertFails(getDoc(doc(f, 'settings/app')));
    // and cannot take the role back
    await assertFails(updateDoc(doc(f, `users/${ADMIN}`), { role: 'admin', status: 'active' }));
  });

  it('the new admin has access', async () => {
    await handover();
    const f = db(TEACHER);
    await assertSucceeds(getDocs(collection(f, 'users')));
    await assertSucceeds(getDocs(fromCut(f, `users/${A}/logs`)));
    await assertSucceeds(getDocs(collection(f, 'auditLog')));
  });
});

describe('pushMessages (admin note sent to a phone)', () => {
  const msg = (uid: string, actorId = ADMIN) => ({ uid, text: 'Hello', actorId, actorName: 'Admin', createdAt: serverTimestamp() });
  it('only the admin can create one, for an existing user, and nobody can read them', async () => {
    await assertSucceeds(setDoc(doc(db(ADMIN), 'pushMessages/m1'), msg(A)));
    await assertFails(setDoc(doc(db(ADMIN), 'pushMessages/m2'), msg('nobody')));
    await assertFails(setDoc(doc(db(ADMIN), 'pushMessages/m3'), { ...msg(A), text: 'x'.repeat(301) }));
    await assertFails(setDoc(doc(db(ADMIN), 'pushMessages/m4'), { ...msg(A), extra: 1 }));
    await assertFails(setDoc(doc(db(A), 'pushMessages/m5'), msg(B, A)));
    await assertFails(getDoc(doc(db(A), 'pushMessages/m1')));
    await assertFails(getDoc(doc(db(ADMIN), 'pushMessages/m1')));
  });
});

describe('nudges (admin "please log today" reminders)', () => {
  const nudge = (uid: string, day: string, actorId = ADMIN) => ({ uid, day, actorId, actorName: 'Admin', createdAt: serverTimestamp() });

  it('admin can nudge a student once per day; the id must match', async () => {
    const f = db(ADMIN);
    await assertSucceeds(setDoc(doc(f, `nudges/${A}_${today}`), nudge(A, today)));
    // a second nudge for the same day is an update, which is not allowed
    await assertFails(setDoc(doc(f, `nudges/${A}_${today}`), nudge(A, today)));
    await assertFails(setDoc(doc(f, `nudges/${B}_${today}`), nudge(A, today)));
    await assertFails(setDoc(doc(f, `nudges/nobody_${today}`), nudge('nobody', today)));
    await assertFails(setDoc(doc(f, `nudges/${B}_${today}`), { ...nudge(B, today), extra: 1 }));
  });

  it('students cannot send nudges, and can only read their own', async () => {
    await assertFails(setDoc(doc(db(A), `nudges/${B}_${today}`), nudge(B, today, A)));
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `nudges/${A}_${today}`), { uid: A, day: today, actorId: ADMIN, actorName: 'Admin', createdAt: Timestamp.now() });
    });
    await assertSucceeds(getDoc(doc(db(A), `nudges/${A}_${today}`)));
    await assertFails(getDoc(doc(db(B), `nudges/${A}_${today}`)));
    await assertFails(getDocs(collection(db(A), 'nudges')));
    await assertSucceeds(getDocs(collection(db(ADMIN), 'nudges')));
    await assertFails(deleteDoc(doc(db(A), `nudges/${A}_${today}`)));
    await assertSucceeds(deleteDoc(doc(db(ADMIN), `nudges/${A}_${today}`)));
  });
});

describe('class templates', () => {
  it('admin can set a template on a class; students cannot', async () => {
    const template = [{ name: 'Quran', target: 1, unit: 'juz' }];
    await assertSucceeds(updateDoc(doc(db(ADMIN), 'classes/class-1'), { template }));
    await assertFails(updateDoc(doc(db(A), 'classes/class-1'), { template }));
    await assertFails(updateDoc(doc(db(ADMIN), 'classes/class-1'), { template: 'not a list' }));
    await assertFails(updateDoc(doc(db(ADMIN), 'classes/class-1'), { other: 1 }));
    const tooMany = Array.from({ length: 51 }, (_, i) => ({ name: `m${i}`, target: 1, unit: '' }));
    await assertFails(updateDoc(doc(db(ADMIN), 'classes/class-1'), { template: tooMany }));
  });

  it('admin can add template mamoolaat to a student and record the change', async () => {
    const f = db(ADMIN);
    const b = writeBatch(f);
    b.set(doc(f, `users/${A}/mamoolaat/tpl1`), {
      name: 'Tasbeeh', target: 100, unit: 'times', active: true, order: 5, createdBy: ADMIN, createdAt: serverTimestamp(),
      createdDate: today, removedDate: null, updatedBy: ADMIN, updatedAt: serverTimestamp(),
    });
    b.set(doc(f, `users/${A}/changes/ch1`), {
      kind: 'added', mamoolId: 'tpl1', mamoolName: 'Tasbeeh', before: null, after: { name: 'Tasbeeh', target: 100, unit: 'times' },
      actorId: ADMIN, actorName: 'Admin', createdAt: serverTimestamp(), seenAt: null,
    });
    await assertSucceeds(b.commit());
    // and the student can then edit or remove it like their own
    await assertSucceeds(updateDoc(doc(db(A), `users/${A}/mamoolaat/tpl1`), { name: 'Tasbih', updatedBy: A, updatedAt: serverTimestamp() }));
  });
});

describe('last seen and device tokens', () => {
  it('a student can record when they last opened the app', async () => {
    await assertSucceeds(updateDoc(doc(db(A), `users/${A}`), { lastSeenAt: serverTimestamp() }));
  });

  it('last seen must be a time', async () => {
    await assertFails(updateDoc(doc(db(A), `users/${A}`), { lastSeenAt: 'x'.repeat(5000) }));
    await assertFails(updateDoc(doc(db(A), `users/${A}`), { lastSeenAt: { toMillis: 1 } }));
  });

  it('a pending sign-up can register a device (to hear about approval); inactive users cannot', async () => {
    const t = { createdAt: serverTimestamp(), lastSeen: serverTimestamp(), userAgent: 'test' };
    await assertSucceeds(setDoc(doc(db(PENDING), `users/${PENDING}/fcmTokens/tok1`), t));
    await assertSucceeds(deleteDoc(doc(db(PENDING), `users/${PENDING}/fcmTokens/tok1`)));
    await assertFails(setDoc(doc(db(INACTIVE), `users/${INACTIVE}/fcmTokens/tok1`), t));
    await assertFails(setDoc(doc(db(PENDING), `users/${A}/fcmTokens/tok1`), t));
  });

  it('the admin can register their own device for sign-up alerts', async () => {
    const t = { createdAt: serverTimestamp(), lastSeen: serverTimestamp(), userAgent: 'test' };
    await assertSucceeds(setDoc(doc(db(ADMIN), `users/${ADMIN}/fcmTokens/tok1`), t));
    await assertSucceeds(updateDoc(doc(db(ADMIN), `users/${ADMIN}`), { reminderEnabled: true }));
  });
});

describe('salah', () => {
  const salah = (day: string, entries: Record<string, string> = { fajr: 'takbir' }) => ({ date: day, entries, updatedAt: serverTimestamp() });

  it('a student can log their own salah within the window, with the four statuses only', async () => {
    const f = db(A);
    await assertSucceeds(setDoc(doc(f, `users/${A}/salah/${today}`), salah(today, { fajr: 'takbir', zuhr: 'jamaat', asr: 'qadha', maghrib: 'missed' })));
    await assertSucceeds(setDoc(doc(f, `users/${A}/salah/${daysAgo(2)}`), salah(daysAgo(2))));
    await assertFails(setDoc(doc(f, `users/${A}/salah/${daysAgo(4)}`), salah(daysAgo(4))));
    await assertFails(setDoc(doc(f, `users/${A}/salah/${tomorrow}`), salah(tomorrow)));
    await assertFails(setDoc(doc(f, `users/${A}/salah/${today}`), salah(today, { fajr: 'done' })));
    await assertFails(setDoc(doc(f, `users/${A}/salah/${today}`), salah(today, { tahajjud: 'takbir' })));
    await assertFails(setDoc(doc(f, `users/${A}/salah/${today}`), { ...salah(today), editedBy: ADMIN }));
  });

  it("students cannot read or write another student's salah; the admin can, stamped", async () => {
    await assertSucceeds(setDoc(doc(db(A), `users/${A}/salah/${today}`), salah(today)));
    await assertFails(getDoc(doc(db(B), `users/${A}/salah/${today}`)));
    await assertFails(setDoc(doc(db(B), `users/${A}/salah/${today}`), salah(today)));
    await assertSucceeds(getDoc(doc(db(ADMIN), `users/${A}/salah/${today}`)));
    await assertSucceeds(setDoc(doc(db(ADMIN), `users/${A}/salah/${CUT}`), { ...salah(CUT), editedBy: ADMIN, editedByName: 'Admin' }));
    await assertFails(setDoc(doc(db(ADMIN), `users/${A}/salah/${CUT}`), salah(CUT)));
    await assertFails(setDoc(doc(db(ADMIN), `users/${A}/salah/${BEFORE}`), { ...salah(BEFORE), editedBy: ADMIN, editedByName: 'Admin' }));
  });
});

describe('Fajr roll and monitor', () => {
  const C = 'student-c'; // in class-2
  const roll = (uid: string, day: string) => `classes/class-1/fajrRoll/${day}`;

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const f = ctx.firestore();
      await setDoc(doc(f, `users/${C}`), profile('student', 'active', { classId: 'class-2' }));
      await setDoc(doc(f, 'classes/class-1'), { name: 'Class 1', fajrMonitorId: TEACHER, fajrMonitorName: 'Teacher' });
      await setDoc(doc(f, 'classes/class-1/meta/roster'), { names: { [A]: 'A', [B]: 'B', [TEACHER]: 'Teacher' } });
    });
  });

  /** What the app does: the salah record and the roll entry in one batch. */
  const coarse = (s: string | null) => (s == null ? null : s === 'missed' || s === 'qadha' ? 'missed' : 'prayed');
  function logFajr(uid: string, day: string, status: string | null, classId = 'class-1', rollStatus = coarse(status)) {
    const f = db(uid);
    const b = writeBatch(f);
    b.set(doc(f, `users/${uid}/salah/${day}`), { date: day, entries: { fajr: status ?? deleteField() }, updatedAt: serverTimestamp() }, { merge: true });
    b.set(doc(f, `classes/${classId}/fajrRoll/${day}`), { r: { [uid]: rollStatus ? { name: uid, status: rollStatus } : deleteField() } }, { merge: true });
    return b.commit();
  }

  it('students write their own roll entry together with their salah', async () => {
    await assertSucceeds(logFajr(A, today, 'missed'));
    await assertSucceeds(logFajr(B, today, 'takbir'));
    await assertSucceeds(logFajr(A, today, 'qadha'));
    await assertSucceeds(logFajr(A, today, null)); // cleared
    await assertSucceeds(logFajr(A, daysAgo(1), 'jamaat'));
  });

  it('a roll entry that does not match the salah record is refused', async () => {
    await assertFails(logFajr(A, today, 'missed', 'class-1', 'prayed'));
    await assertFails(logFajr(A, today, 'takbir', 'class-1', 'missed'));
    await assertFails(logFajr(A, today, 'qadha', 'class-1', 'qadha')); // only missed/prayed are stored
    const f = db(A); // roll only, without the salah record
    await assertFails(setDoc(doc(f, roll(A, today)), { r: { [A]: { name: 'A', status: 'prayed' } } }, { merge: true }));
  });

  it("a student cannot write a classmate's key, another class's roll, or a locked day", async () => {
    await assertSucceeds(logFajr(A, today, 'takbir'));
    const f = db(B);
    const b = writeBatch(f);
    b.set(doc(f, `users/${B}/salah/${today}`), { date: today, entries: { fajr: 'takbir' }, updatedAt: serverTimestamp() }, { merge: true });
    b.set(doc(f, roll(B, today)), { r: { [A]: { name: 'A', status: 'missed' } } }, { merge: true });
    await assertFails(b.commit());
    await assertFails(logFajr(A, today, 'takbir', 'class-2'));
    await assertFails(logFajr(A, daysAgo(5), 'takbir'));
  });

  it('only the admin and the class monitor can read the roll and roster', async () => {
    await assertSucceeds(logFajr(A, today, 'missed'));
    await assertSucceeds(getDoc(doc(db(TEACHER), roll(A, today))));
    await assertSucceeds(getDoc(doc(db(TEACHER), roll(A, daysAgo(3))))); // no doc yet: still allowed
    await assertSucceeds(getDoc(doc(db(TEACHER), 'classes/class-1/meta/roster')));
    await assertSucceeds(getDoc(doc(db(ADMIN), roll(A, today))));
    await assertFails(getDoc(doc(db(A), roll(A, today))));
    await assertFails(getDoc(doc(db(B), 'classes/class-1/meta/roster')));
    await assertFails(getDoc(doc(db(C), roll(A, today))));
  });

  it('the monitor need not be in the class, but loses access when deactivated', async () => {
    await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), `users/${TEACHER}`), { classId: 'class-2' }));
    await assertSucceeds(getDoc(doc(db(TEACHER), roll(A, today))));
    await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), `users/${TEACHER}`), { status: 'inactive' }));
    await assertFails(getDoc(doc(db(TEACHER), roll(A, today))));
  });

  it('one monitor can cover several classes', async () => {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'classes/class-2'), { name: 'Class 2', fajrMonitorId: TEACHER }));
    await assertSucceeds(getDoc(doc(db(TEACHER), 'classes/class-2/fajrRoll/' + today)));
    await assertSucceeds(getDoc(doc(db(TEACHER), roll(A, today))));
  });

  it('a monitor in another class cannot read this class', async () => {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'classes/class-2'), { name: 'Class 2', fajrMonitorId: C }));
    await assertFails(getDoc(doc(db(C), roll(A, today))));
  });

  it('the admin can find and remove a deleted student\'s roll entries and roster name; students cannot', async () => {
    await assertSucceeds(logFajr(A, today, 'missed'));
    await assertSucceeds(logFajr(B, today, 'takbir'));
    await assertFails(updateDoc(doc(db(B), roll(A, today)), new FieldPath('r', A), deleteField()));
    const f = db(ADMIN);
    const found = await assertSucceeds(
      getDocs(query(collection(f, 'classes/class-1/fajrRoll'), where(new FieldPath('r', A, 'status'), 'in', ['missed', 'prayed']))),
    );
    if (found.size !== 1) throw new Error(`expected 1 roll doc, got ${found.size}`);
    await assertSucceeds(updateDoc(found.docs[0].ref, new FieldPath('r', A), deleteField()));
    await assertSucceeds(updateDoc(doc(f, 'classes/class-1/meta/roster'), new FieldPath('names', A), deleteField()));
  });

  it('only the admin sets the monitor, who must be an active user; the monitor cannot write the roster', async () => {
    await assertSucceeds(updateDoc(doc(db(ADMIN), 'classes/class-1'), { fajrMonitorId: A, fajrMonitorName: 'A' }));
    await assertSucceeds(updateDoc(doc(db(ADMIN), 'classes/class-1'), { fajrMonitorId: C, fajrMonitorName: 'C' }));
    await assertFails(updateDoc(doc(db(ADMIN), 'classes/class-1'), { fajrMonitorId: PENDING, fajrMonitorName: 'P' }));
    await assertFails(updateDoc(doc(db(ADMIN), 'classes/class-1'), { fajrMonitorId: 'nobody', fajrMonitorName: 'N' }));
    await assertFails(updateDoc(doc(db(A), 'classes/class-1'), { fajrMonitorId: A }));
    await assertFails(setDoc(doc(db(TEACHER), 'classes/class-1/meta/roster'), { names: {} }));
    await assertSucceeds(setDoc(doc(db(ADMIN), 'classes/class-1/meta/roster'), { names: { [A]: 'A' } }));
  });
});

describe('limited admin (assistant)', () => {
  const ASSIST = 'assistant-uid';
  const audit = (uid: string, action: string) => ({ actorId: uid, actorName: 'x', action, details: {}, createdAt: serverTimestamp() });
  const ALLOWED = ['user.approve', 'user.reject', 'user.deactivate', 'user.reactivate', 'user.move', 'user.rename', 'user.pending', 'user.delete', 'user.assistant', 'user.unassistant',
    'class.create', 'class.rename', 'class.delete', 'class.template', 'class.fajrMonitor', 'class.weekendRep', 'comment.add', 'comment.delete', 'nudge.send', 'settings.update', 'admin.transfer'];

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const f = ctx.firestore();
      await setDoc(doc(f, `users/${ASSIST}`), profile('assistant', 'active'));
      await setDoc(doc(f, `users/${A}/salah/${today}`), { date: today, entries: { fajr: 'jamaat' }, updatedAt: Timestamp.now() });
      await setDoc(doc(f, `users/${A}/changes/ch1`), { kind: 'added', actorId: ADMIN, createdAt: Timestamp.now(), seenAt: null });
      await setDoc(doc(f, `classes/class-1/fajrRoll/${today}`), { r: { [A]: { status: 'prayed' } } });
      await setDoc(doc(f, 'auditLog/a1'), { actorId: ADMIN, action: 'log.edit', details: { mamoolName: 'Quran' }, createdAt: Timestamp.now() });
      await setDoc(doc(f, 'auditLog/a2'), { actorId: ADMIN, action: 'user.approve', details: {}, createdAt: Timestamp.now() });
    });
  });

  it("cannot see or change anyone's mamoolaat, logs, salah, list changes, devices or the Fajr roll", async () => {
    const f = db(ASSIST);
    await assertFails(getDocs(collection(f, `users/${A}/mamoolaat`)));
    await assertFails(getDoc(doc(f, `users/${A}/mamoolaat/m1`)));
    await assertFails(getDocs(collection(f, `users/${A}/logs`)));
    await assertFails(getDoc(doc(f, `users/${A}/logs/${daysAgo(1)}`)));
    await assertFails(getDoc(doc(f, `users/${A}/salah/${today}`)));
    await assertFails(getDocs(collection(f, `users/${A}/changes`)));
    await assertFails(getDocs(collection(f, `users/${A}/pushSubs`)));
    await assertFails(getDoc(doc(f, `classes/class-1/fajrRoll/${today}`)));
    await assertFails(setDoc(doc(f, `users/${A}/logs/${today}`), { ...logDoc(today), editedBy: ASSIST, editedByName: 'x' }));
    await assertFails(setDoc(doc(f, `users/${A}/salah/${today}`), { date: today, entries: { fajr: 'missed' }, updatedAt: serverTimestamp(), editedBy: ASSIST, editedByName: 'x' }));
    await assertFails(deleteDoc(doc(f, `users/${A}/mamoolaat/m1`)));
    await assertFails(deleteDoc(doc(f, `users/${A}/logs/${daysAgo(1)}`)));
    await assertFails(setDoc(doc(f, `classes/class-1/fajrRoll/${today}`), { r: {} }));
  });

  it('manages students: reads profiles, approves, moves, renames, deactivates', async () => {
    const f = db(ASSIST);
    await assertSucceeds(getDocs(collection(f, 'users')));
    await assertSucceeds(updateDoc(doc(f, `users/${PENDING}`), { status: 'active', classId: 'class-1' }));
    await assertSucceeds(updateDoc(doc(f, `users/${A}`), { classId: 'class-2' }));
    await assertSucceeds(updateDoc(doc(f, `users/${A}`), { name: 'Aisha' }));
    await assertSucceeds(updateDoc(doc(f, `users/${B}`), { status: 'inactive' }));
    await assertFails(updateDoc(doc(f, `users/${A}`), { classId: 'no-such-class' }));
    await assertFails(updateDoc(doc(f, `users/${A}`), { email: 'x@example.com' }));
  });

  it('cannot delete a student, hand out roles, or touch the admin', async () => {
    const f = db(ASSIST);
    await assertFails(deleteDoc(doc(f, `users/${A}`)));
    await assertFails(updateDoc(doc(f, `users/${A}`), { role: 'assistant' }));
    await assertFails(updateDoc(doc(f, `users/${A}`), { role: 'admin' }));
    await assertFails(updateDoc(doc(f, `users/${ASSIST}`), { role: 'admin' }));
    await assertFails(updateDoc(doc(f, `users/${ADMIN}`), { status: 'inactive' }));
    await assertFails(updateDoc(doc(f, `users/${ADMIN}`), { name: 'Hacked' }));
    // nor take the admin role through a "handover" batch
    const b = writeBatch(f);
    b.update(doc(f, `users/${ASSIST}`), { role: 'admin' });
    b.update(doc(f, `users/${ADMIN}`), { role: 'student', status: 'inactive', handedOverTo: ASSIST });
    await assertFails(b.commit());
  });

  it('runs classes, settings, notes and reminders', async () => {
    const f = db(ASSIST);
    await assertSucceeds(setDoc(doc(f, 'classes/class-3'), { name: 'Class 3' }));
    await assertSucceeds(updateDoc(doc(f, 'classes/class-1'), { name: 'Renamed', template: [{ name: 'Quran', target: 1, unit: 'juz' }] }));
    await assertSucceeds(updateDoc(doc(f, 'classes/class-1'), { fajrMonitorId: A }));
    await assertSucceeds(setDoc(doc(f, 'classes/class-1/meta/monitor'), { name: 'A' }));
    await assertSucceeds(setDoc(doc(f, 'classes/class-1/meta/roster'), { names: { [A]: 'A' } }));
    await assertSucceeds(deleteDoc(doc(f, 'classes/class-2')));
    await assertSucceeds(setDoc(doc(f, 'settings/app'), { backfillDays: 3, weekStart: 1, timezone: 'UTC', utcOffsetMinutes: 0, attentionThreshold: 60, attentionNoLogDays: 3, defaultReminderTime: '20:00' }));
    await assertSucceeds(setDoc(doc(f, `users/${A}/comments/c9`), { text: 'Salam', authorId: ASSIST, authorName: 'x', createdAt: serverTimestamp(), readAt: null }));
    await assertSucceeds(getDocs(collection(f, `users/${A}/comments`)));
    await assertSucceeds(deleteDoc(doc(f, `users/${A}/comments/c1`)));
    await assertSucceeds(setDoc(doc(f, `nudges/${A}_${today}`), { uid: A, day: today, actorId: ASSIST, actorName: 'x', createdAt: serverTimestamp() }));
    await assertSucceeds(setDoc(doc(f, 'pushMessages/p1'), { uid: A, text: 'hi', actorId: ASSIST, actorName: 'x', createdAt: serverTimestamp() }));
  });

  it('audit log: only the kinds that hold no individual records', async () => {
    const f = db(ASSIST);
    await assertSucceeds(setDoc(doc(f, 'auditLog/n1'), audit(ASSIST, 'user.approve')));
    await assertFails(setDoc(doc(f, 'auditLog/n2'), audit(ASSIST, 'log.edit')));
    await assertFails(setDoc(doc(f, 'auditLog/n3'), audit(ADMIN, 'user.approve')));
    await assertSucceeds(getDoc(doc(f, 'auditLog/a2')));
    await assertFails(getDoc(doc(f, 'auditLog/a1')));
    await assertFails(getDocs(collection(f, 'auditLog')));
    await assertSucceeds(getDocs(query(collection(f, 'auditLog'), where('action', 'in', ALLOWED))));
    await assertFails(getDocs(query(collection(f, 'auditLog'), where('action', 'in', [...ALLOWED, 'log.edit']))));
    await assertSucceeds(getDocs(collection(db(ADMIN), 'auditLog')));
  });

  it('only the admin makes or unmakes a limited admin, and only an active one', async () => {
    await assertFails(updateDoc(doc(db(A), `users/${A}`), { role: 'assistant' }));
    await assertFails(updateDoc(doc(db(ADMIN), `users/${PENDING}`), { role: 'assistant' }));
    await assertSucceeds(updateDoc(doc(db(ADMIN), `users/${TEACHER}`), { role: 'assistant', status: 'active', classId: null }));
    await assertSucceeds(getDocs(collection(db(TEACHER), 'users')));
    await assertFails(getDocs(collection(db(TEACHER), `users/${A}/logs`)));
    await assertSucceeds(updateDoc(doc(db(ADMIN), `users/${TEACHER}`), { role: 'student' }));
    await assertFails(getDocs(collection(db(TEACHER), 'users')));
    // a deactivated limited admin loses everything
    await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), `users/${ASSIST}`), { status: 'inactive' }));
    await assertFails(getDocs(collection(db(ASSIST), 'users')));
  });

  it('the admin can hand the admin role to a limited admin', async () => {
    const f = db(ADMIN);
    const b = writeBatch(f);
    b.update(doc(f, `users/${ASSIST}`), { role: 'admin', status: 'active', classId: null });
    b.update(doc(f, `users/${ADMIN}`), { role: 'student', status: 'inactive', classId: null, handedOverTo: ASSIST });
    await assertSucceeds(b.commit());
    await assertSucceeds(getDocs(fromCut(db(ASSIST), `users/${A}/logs`)));
  });
});

describe('class details are not public', () => {
  const C = 'student-c';
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const f = ctx.firestore();
      await setDoc(doc(f, `users/${C}`), profile('student', 'active', { classId: 'class-2' }));
      await setDoc(doc(f, 'classes/class-1'), { name: 'Class 1', fajrMonitorId: TEACHER });
      await setDoc(doc(f, 'classes/class-1/meta/monitor'), { name: 'Teacher' });
      await setDoc(doc(f, 'users/rejected-uid'), profile('student', 'rejected'));
    });
  });

  it('someone with only a Google account reads no classes; people who signed up do', async () => {
    await assertFails(getDocs(collection(db(null), 'classes')));
    await assertFails(getDocs(collection(db('stranger'), 'classes')));
    await assertFails(getDoc(doc(db('stranger'), 'classes/class-1')));
    await assertFails(getDocs(collection(db(INACTIVE), 'classes')));
    await assertFails(getDocs(collection(db('rejected-uid'), 'classes')));
    await assertSucceeds(getDocs(collection(db(PENDING), 'classes')));
    await assertSucceeds(getDocs(collection(db(A), 'classes')));
  });

  it("the Fajr monitor's name is readable only by that class, the monitor and the staff", async () => {
    await assertSucceeds(getDoc(doc(db(A), 'classes/class-1/meta/monitor')));
    await assertSucceeds(getDoc(doc(db(TEACHER), 'classes/class-1/meta/monitor')));
    await assertSucceeds(getDoc(doc(db(ADMIN), 'classes/class-1/meta/monitor')));
    await assertFails(getDoc(doc(db(C), 'classes/class-1/meta/monitor')));
    await assertFails(getDoc(doc(db(PENDING), 'classes/class-1/meta/monitor')));
    await assertFails(getDoc(doc(db('stranger'), 'classes/class-1/meta/monitor')));
    await assertFails(setDoc(doc(db(A), 'classes/class-1/meta/monitor'), { name: 'Me' }));
    await assertSucceeds(setDoc(doc(db(ADMIN), 'classes/class-1/meta/monitor'), { name: 'New' }));
    await assertFails(setDoc(doc(db(ADMIN), 'classes/class-1/meta/monitor'), { name: 'New', extra: 1 }));
    await assertSucceeds(deleteDoc(doc(db(ADMIN), 'classes/class-1/meta/monitor')));
  });
});

describe('names', () => {
  it('a student sets their name while signing up, but cannot change it once approved', async () => {
    await assertSucceeds(updateDoc(doc(db(PENDING), `users/${PENDING}`), { name: 'New Name' }));
    await assertFails(updateDoc(doc(db(A), `users/${A}`), { name: 'Someone Else' }));
    await assertFails(updateDoc(doc(db(INACTIVE), `users/${INACTIVE}`), { name: 'Someone Else' }));
    await assertSucceeds(updateDoc(doc(db(A), `users/${A}`), { reminderEnabled: true }));
    await assertSucceeds(updateDoc(doc(db(ADMIN), `users/${A}`), { name: 'Corrected' }));
  });
});

describe('Fajr roll written on its own, after the salah record', () => {
  const salahDoc = (status: string) => ({ date: today, entries: { fajr: status }, updatedAt: serverTimestamp() });

  it('needs no name, and must still match the salah record', async () => {
    const f = db(A);
    await assertFails(setDoc(doc(f, `classes/class-1/fajrRoll/${today}`), { r: { [A]: { status: 'prayed' } } }, { merge: true }));
    await assertSucceeds(setDoc(doc(f, `users/${A}/salah/${today}`), salahDoc('missed'), { merge: true }));
    await assertFails(setDoc(doc(f, `classes/class-1/fajrRoll/${today}`), { r: { [A]: { status: 'prayed' } } }, { merge: true }));
    await assertSucceeds(setDoc(doc(f, `classes/class-1/fajrRoll/${today}`), { r: { [A]: { status: 'missed' } } }, { merge: true }));
    await assertFails(setDoc(doc(f, `classes/class-1/fajrRoll/${today}`), { r: { [A]: { status: 'missed', note: 'x' } } }, { merge: true }));
  });

  it('a student moved to another class keeps their salah record; the roll follows to the new class', async () => {
    const f = db(A);
    await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), `users/${A}`), { classId: 'class-2' }));
    // the phone still thinks class-1: the salah record is saved, only the stale roll write is refused
    await assertSucceeds(setDoc(doc(f, `users/${A}/salah/${today}`), salahDoc('jamaat'), { merge: true }));
    await assertFails(setDoc(doc(f, `classes/class-1/fajrRoll/${today}`), { r: { [A]: { status: 'prayed' } } }, { merge: true }));
    await assertSucceeds(setDoc(doc(f, `classes/class-2/fajrRoll/${today}`), { r: { [A]: { status: 'prayed' } } }, { merge: true }));
  });
});

describe('weekend salah representative', () => {
  const ASSIST = 'assistant-uid';
  const C = 'student-c'; // in class-2
  const FRI = '2026-11-20';
  const SAT = '2026-11-21';
  const SUN = '2026-11-22';
  const MON = '2026-11-23';

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const f = ctx.firestore();
      await setDoc(doc(f, `users/${ASSIST}`), profile('assistant', 'active'));
      await setDoc(doc(f, `users/${C}`), profile('student', 'active', { classId: 'class-2' }));
      await setDoc(doc(f, 'classes/class-1'), { name: 'Class 1', weekendRepId: B });
      await setDoc(doc(f, 'classes/class-2'), { name: 'Class 2', weekendRepId: C });
      for (const uid of [A, C, ADMIN])
        for (const day of [FRI, SAT, SUN, MON])
          await setDoc(doc(f, `users/${uid}/salah/${day}`), { date: day, entries: { fajr: 'jamaat' }, updatedAt: Timestamp.now() });
      await setDoc(doc(f, 'classes/class-1/meta/roster'), { names: { [A]: 'A', [B]: 'B' } });
      await setDoc(doc(f, 'classes/class-1/meta/weekendRep'), { name: 'B' });
    });
  });

  it("reads a classmate's Saturday and Sunday salah, one day at a time", async () => {
    const f = db(B);
    await assertSucceeds(getDoc(doc(f, `users/${A}/salah/${SAT}`)));
    await assertSucceeds(getDoc(doc(f, `users/${A}/salah/${SUN}`)));
    await assertSucceeds(getDoc(doc(f, `users/${A}/salah/2026-11-28`))); // not logged yet: still allowed
    await assertSucceeds(getDoc(doc(f, 'classes/class-1/meta/roster')));
  });

  it('cannot read weekdays, list or query salah, or read anything else of theirs', async () => {
    const f = db(B);
    await assertFails(getDoc(doc(f, `users/${A}/salah/${FRI}`)));
    await assertFails(getDoc(doc(f, `users/${A}/salah/${MON}`)));
    await assertFails(getDocs(collection(f, `users/${A}/salah`)));
    await assertFails(getDocs(query(collection(f, `users/${A}/salah`), where('date', '==', SAT))));
    await assertFails(getDoc(doc(f, `users/${A}/logs/${daysAgo(1)}`)));
    await assertFails(getDocs(collection(f, `users/${A}/mamoolaat`)));
    await assertFails(getDoc(doc(f, `users/${A}`)));
    await assertFails(setDoc(doc(f, `users/${A}/salah/${SAT}`), { date: SAT, entries: { fajr: 'missed' }, updatedAt: serverTimestamp() }));
  });

  it('only covers their own class, and never the admin', async () => {
    const f = db(B);
    await assertFails(getDoc(doc(f, `users/${C}/salah/${SAT}`)));
    await assertFails(getDoc(doc(f, `users/${ADMIN}/salah/${SAT}`)));
    await assertFails(getDoc(doc(f, 'classes/class-2/meta/roster')));
    // another student of the class who is not the rep sees nothing
    await assertFails(getDoc(doc(db(A), `users/${B}/salah/${SAT}`)));
  });

  it('need not be in the class (and keeps access if moved), but loses it when deactivated', async () => {
    await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), `users/${B}`), { classId: 'class-2' }));
    await assertSucceeds(getDoc(doc(db(B), `users/${A}/salah/${SAT}`)));
    await assertSucceeds(getDoc(doc(db(B), 'classes/class-1/meta/roster')));
    await assertFails(getDoc(doc(db(B), `users/${C}/salah/${SAT}`))); // class-2's rep is C, not B
    await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), `users/${B}`), { status: 'inactive' }));
    await assertFails(getDoc(doc(db(B), `users/${A}/salah/${SAT}`)));
  });

  it('one student can be the weekend rep of several classes', async () => {
    await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'classes/class-2'), { weekendRepId: B }));
    await assertSucceeds(getDoc(doc(db(B), `users/${A}/salah/${SAT}`)));
    await assertSucceeds(getDoc(doc(db(B), `users/${C}/salah/${SUN}`)));
    await assertFails(getDoc(doc(db(B), `users/${C}/salah/${MON}`)));
  });

  it("the class's students can read the rep's name; other classes cannot", async () => {
    await assertSucceeds(getDoc(doc(db(A), 'classes/class-1/meta/weekendRep')));
    await assertFails(getDoc(doc(db(C), 'classes/class-1/meta/weekendRep')));
    await assertFails(getDoc(doc(db(PENDING), 'classes/class-1/meta/weekendRep')));
  });

  it('the limited admin (or admin) chooses any active student; nobody else can', async () => {
    const f = db(ASSIST);
    await assertSucceeds(updateDoc(doc(f, 'classes/class-1'), { weekendRepId: A }));
    await assertSucceeds(setDoc(doc(f, 'classes/class-1/meta/weekendRep'), { name: 'A' }));
    await assertSucceeds(setDoc(doc(f, 'auditLog/w1'), { actorId: ASSIST, actorName: 'x', action: 'class.weekendRep', details: {}, createdAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(doc(f, 'classes/class-1'), { weekendRepId: C })); // from another class
    await assertFails(updateDoc(doc(f, 'classes/class-1'), { weekendRepId: PENDING }));
    await assertFails(updateDoc(doc(f, 'classes/class-1'), { weekendRepId: ASSIST }));
    await assertFails(updateDoc(doc(f, 'classes/class-1'), { weekendRepId: 'nobody' }));
    await assertSucceeds(updateDoc(doc(f, 'classes/class-1'), { weekendRepId: null }));
    await assertSucceeds(deleteDoc(doc(f, 'classes/class-1/meta/weekendRep')));
    await assertSucceeds(updateDoc(doc(db(ADMIN), 'classes/class-1'), { weekendRepId: B }));
    await assertFails(updateDoc(doc(db(A), 'classes/class-1'), { weekendRepId: A }));
    await assertFails(setDoc(doc(db(A), 'classes/class-1/meta/weekendRep'), { name: 'A' }));
    // the limited admin still can't read the salah themselves
    await assertFails(getDoc(doc(f, `users/${A}/salah/${SAT}`)));
  });

  it('a class can still be renamed after its rep has been deactivated', async () => {
    await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), `users/${B}`), { status: 'inactive' }));
    await assertSucceeds(updateDoc(doc(db(ASSIST), 'classes/class-1'), { name: 'Mishkat' }));
  });
});

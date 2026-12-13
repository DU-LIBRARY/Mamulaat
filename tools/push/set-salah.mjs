// Sets one student's salah for one day on their behalf (e.g. they forgot to log it), with any
// status including Takbir Ula, which the admin's screen cannot give. Writes what the app itself
// writes: users/{uid}/salah/{day}, the class's Fajr register, and an audit log entry.
// Run by .github/workflows/set-salah.yml. Without CONFIRM=SET it only shows what it would do.
import admin from 'firebase-admin';

const NAMES = ['fajr', 'zuhr', 'asr', 'maghrib', 'isha'];
const STATUSES = ['takbir', 'jamaat', 'qadha', 'missed'];
const SHORT = { t: 'takbir', j: 'jamaat', q: 'qadha', m: 'missed' };

const { FIREBASE_SERVICE_ACCOUNT, STUDENT = '', DAY = '', ENTRIES = '', CONFIRM = '' } = process.env;
const fail = (msg) => {
  console.log(`::error::${msg}`);
  process.exit(1);
};

const day = DAY.trim();
const asDate = new Date(`${day}T00:00:00Z`);
if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(asDate.getTime()) || asDate.toISOString().slice(0, 10) !== day) {
  fail(`Day must be a real date as YYYY-MM-DD, got "${DAY}".`);
}

// Five values in order Fajr, Zuhr, Asr, Maghrib, Isha; "-" leaves that salah as it is.
const parts = ENTRIES.split(/[\s,]+/).filter(Boolean).map((p) => p.toLowerCase());
if (parts.length !== 5) fail(`Entries must be 5 values in order Fajr, Zuhr, Asr, Maghrib, Isha; got ${parts.length}.`);
const entries = {};
parts.forEach((p, i) => {
  if (p === '-') return;
  const status = SHORT[p] ?? p;
  if (!STATUSES.includes(status)) fail(`"${p}" is not a status. Use ${STATUSES.join(', ')} (or t, j, q, m), or - to leave one as it is.`);
  entries[NAMES[i]] = status;
});
if (!Object.keys(entries).length) fail('Nothing to set: every entry is "-".');

if (process.env.FIRESTORE_EMULATOR_HOST) admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT ?? 'demo-mamulaat' });
else admin.initializeApp({ credential: admin.credential.cert(JSON.parse(FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore();

// The student: their id, or part of their name. It must point at exactly one student.
const wanted = STUDENT.trim().toLowerCase();
if (!wanted) fail('Give the student\'s name (or part of it) or their id.');
const classNames = new Map((await db.collection('classes').get()).docs.map((c) => [c.id, c.data().name ?? c.id]));
const students = (await db.collection('users').get()).docs.filter((u) => u.data().role === 'student');
const describe = (u) => `${u.data().name ?? '(no name)'} | class: ${classNames.get(u.data().classId) ?? 'none'} | ${u.data().status} | id: ${u.id}`;
const byId = students.filter((u) => u.id.toLowerCase() === wanted);
const matches = byId.length ? byId : students.filter((u) => (u.data().name ?? '').toLowerCase().includes(wanted));
if (!matches.length) fail(`No student matches "${STUDENT}".`);
if (matches.length > 1) {
  console.log(matches.map(describe).join('\n'));
  fail(`${matches.length} students match "${STUDENT}". Run again with the id of the one you mean.`);
}
const student = matches[0];
const { classId = null } = student.data();

const salahRef = student.ref.collection('salah').doc(day);
const before = (await salahRef.get()).data()?.entries ?? {};
const weekday = asDate.toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
console.log(`Student: ${describe(student)}`);
console.log(`Day: ${weekday} ${day}`);
for (const n of NAMES) {
  const was = before[n] ?? 'not logged';
  console.log(`  ${n.padEnd(8)} ${n in entries ? `${was} -> ${entries[n]}` : `${was} (left as it is)`}`);
}

if (CONFIRM !== 'SET') {
  console.log('::notice::Dry run: nothing was changed. Run again with SET in the confirm box to save this.');
  process.exit(0);
}

const batch = db.batch();
batch.set(salahRef, { date: day, entries, updatedAt: admin.firestore.FieldValue.serverTimestamp(), editedBy: 'github-action' }, { merge: true });
// The Fajr register keeps only missed (missed or qadha) or prayed (takbir or jamaat).
if (entries.fajr && classId) {
  const status = ['missed', 'qadha'].includes(entries.fajr) ? 'missed' : 'prayed';
  batch.set(db.doc(`classes/${classId}/fajrRoll/${day}`), { r: { [student.id]: { status } } }, { merge: true });
}
batch.set(db.collection('auditLog').doc(), {
  actorId: 'github-action',
  actorName: 'Set salah job',
  action: 'salah.edit',
  details: { studentId: student.id, day, entries, before },
  createdAt: admin.firestore.FieldValue.serverTimestamp(),
});
await batch.commit();
console.log(`Saved ${Object.keys(entries).length} salah for ${student.data().name ?? student.id} on ${day}.`);

import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { BrowserRouter, Navigate, NavLink, Route, Routes } from 'react-router-dom';
import { configMissing } from './firebase';
import { SessionProvider, useSession } from './hooks/useSession';
import { StudentDataProvider, useMyData } from './hooks/useStudentData';
import { FullScreen, Spinner } from './components/ui';
import { Splash } from './components/quiet';
import { Layout } from './components/Layout';
import { SignIn } from './pages/SignIn';
import { ConfigMissing, Waiting } from './pages/Waiting';
import { Signup } from './pages/Signup';
import { Onboarding } from './pages/student/Onboarding';
import { LogDay } from './pages/student/LogDay';
import { Week } from './pages/student/Week';
import { Salah } from './pages/student/Salah';
import { FajrRoll } from './pages/student/FajrRoll';
import { WeekendSalah } from './pages/student/WeekendSalah';
import { Messages } from './pages/student/Messages';
import { ManageMamoolaat } from './pages/student/ManageMamoolaat';
import { Me } from './pages/student/Me';
import { DialogProvider } from './components/Dialog';
import { UndoProvider } from './components/Undo';
import { classesCol, syncClassMamoolaat, syncFajrRoll, touchLastSeen, updateOwnProfile } from './lib/db';
import { doc } from 'firebase/firestore';
import { useDocData } from './hooks/useFirestore';
import { checkLeftovers } from './lib/unsynced';
import { addDays, isDayEditable } from './lib/dates';
import { setBadge } from './lib/badge';
import { dayStats } from './lib/scoring';
import { UpdatePrompt } from './components/UpdatePrompt';
import { onForegroundMessage, refreshToken } from './lib/messaging';
import { IconInbox, IconLog, IconPerson, IconSalah, IconWeek } from './components/icons';
import { Toast } from './components/Toast';
import { NotificationSetup } from './components/NotificationSetup';
import type { ClassDoc, SalahStatus } from './types';

// The teacher's side loads only for the teacher, so students never parse it.
const AdminRoutes = lazy(() => import('./AdminRoutes'));

function StudentRoutes() {
  const { profile, today, settings } = useSession();
  const data = useMyData();
  const [toast, setToast] = useState<string | null>(null);
  const uid = profile!.id;

  // Home Screen icon badge: how many of today's mamoolaat are still unmarked (see lib/badge.ts).
  const todayStats = dayStats(today, data.logs.get(today), data.all);
  const remaining = todayStats.scheduled - todayStats.logged;
  const nextScheduled = dayStats(addDays(today, 1), undefined, data.all).scheduled;
  useEffect(() => {
    if (data.loading) return;
    setBadge({ tz: settings.timezone, day: today, remaining, nextDay: addDays(today, 1), nextScheduled });
  }, [data.loading, settings.timezone, today, remaining, nextScheduled]);

  useEffect(() => {
    // Per device: keeps this device's subscription alive if it has notifications on, and marks the
    // account as reachable if an older version of the app had switched it off from another device.
    refreshToken(uid).then((ok) => {
      if (ok && !profile?.reminderEnabled) updateOwnProfile(uid, { reminderEnabled: true });
    });
    let unsub: (() => void) | undefined;
    onForegroundMessage((t, b) => setToast(`${t}: ${b}`)).then((u) => (unsub = u));
    return () => unsub?.();
  }, [uid]); // once per sign-in

  // "Last seen" for the admin's Students page: at most every 30 minutes, when the app is in front.
  const lastSeenMs = profile?.lastSeenAt?.toMillis?.() ?? 0;
  useEffect(() => {
    const touch = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastSeenMs > 30 * 60_000) touchLastSeen(uid);
    };
    touch();
    document.addEventListener('visibilitychange', touch);
    return () => document.removeEventListener('visibilitychange', touch);
  }, [uid, lastSeenMs]);

  // Entries left unsent by an earlier session: find out whether the server took them.
  useEffect(() => {
    const run = () => void checkLeftovers(uid);
    run();
    window.addEventListener('online', run);
    return () => window.removeEventListener('online', run);
  }, [uid]);

  // Keep the class's Fajr roll in step with the student's own Fajr: once a day, and again when
  // their class changes (a Fajr logged around a class move would otherwise miss the new roll).
  const classId = profile!.classId;
  const salahReady = !data.loading;
  useEffect(() => {
    if (!classId || !salahReady) return;
    const mark = `${classId}|${today}`;
    const k = `mamulaat.rollSynced.${uid}`;
    if (localStorage.getItem(k) === mark) return;
    const fajr: Record<string, SalahStatus | undefined> = {};
    for (const [day, rec] of data.salah) if (isDayEditable(day, today, settings.backfillDays)) fajr[day] = rec.entries?.fajr;
    if (!data.salah.size) return; // nothing logged (or not loaded yet): look again when it is
    syncFajrRoll({ uid, name: '', classId }, fajr);
    localStorage.setItem(k, mark);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, classId, today, salahReady, data.salah.size]);

  // Class mamoolaat follow the class: whatever the class's list is now, this student has it, and
  // not the class mamoolaat of a class they've left. Their own mamoolaat are never touched.
  // (The admin does this too when they change things; this covers a limited admin's changes and
  // anything missed while offline.)
  const cls = useDocData<ClassDoc>(classId ? doc(classesCol(), classId) : null, `class:${classId ?? ''}`);
  const lastSync = useRef('');
  useEffect(() => {
    if (data.loading || (classId && !cls.data)) return; // wait for both (and never act on a class that failed to load)
    const key = JSON.stringify([classId, cls.data?.template ?? null, data.all.map((m) => [m.id, m.active, m.fromClass, m.classItem, m.optedOut, m.name, m.target, m.unit])]);
    if (lastSync.current === key) return;
    lastSync.current = key;
    syncClassMamoolaat(uid, data.all, classId ? { id: classId, template: cls.data?.template } : null, today, { uid, name: profile!.name ?? '' }).done.catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, classId, cls.data, data.loading, data.all, today]);

  if (data.loading && !data.all.length) return <Splash status="Loading your mamoolaat…" />;
  if (!profile!.onboarded) return <Onboarding />;

  return (
    <NotificationSetup profile={profile!} purpose="Your daily reminder to fill in your mamoolaat and salah, and messages from your teacher, come as notifications.">
      <Layout
        nav={[
          { to: '/', label: 'Mamool', icon: <IconLog />, end: true, also: ['/log', '/mamoolaat'] },
          { to: '/salah', label: 'Salah', icon: <IconSalah /> },
          { to: '/week', label: 'Week', icon: <IconWeek /> },
          { to: '/messages', label: 'Inbox', icon: <IconInbox />, badge: data.unreadComments + data.unseenChanges },
        ]}
        right={
          <NavLink
            to="/me"
            className={({ isActive }) =>
              `inline-flex h-11 items-center gap-1.5 rounded-full px-3 text-sm transition-colors ${isActive ? 'bg-slate-100 text-slate-900' : 'text-slate-600 hover:text-slate-900'}`
            }
          >
            <IconPerson />
            <span>Me</span>
          </NavLink>
        }
      >
        {toast && <Toast text={toast} onClose={() => setToast(null)} />}
        <Routes>
          <Route path="/" element={<LogDay />} />
          <Route path="/log" element={<Navigate to="/" replace />} />
          <Route path="/log/:day" element={<LogDay />} />
          <Route path="/salah" element={<Salah />} />
          <Route path="/salah/fajr" element={<FajrRoll />} />
          <Route path="/salah/weekend" element={<WeekendSalah />} />
          <Route path="/salah/:day" element={<Salah />} />
          <Route path="/week" element={<Week />} />
          <Route path="/messages" element={<Messages />} />
          <Route path="/mamoolaat" element={<ManageMamoolaat />} />
          <Route path="/me" element={<Me />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Layout>
    </NotificationSetup>
  );
}

function Gate() {
  const { user, profile, profileError, isAdmin, signOut, removed, dismissRemoved } = useSession();
  if (removed) {
    return (
      <FullScreen>
        <h1 className="display text-[34px] leading-tight">Your account was removed</h1>
        <p className="mt-3 max-w-sm text-slate-600">
          Your teacher removed your Mamūlāt account and its data, and you have been signed out. If you think this is a mistake, please talk to your teacher.
        </p>
        <p className="mt-2 max-w-sm text-sm text-slate-500">If you sign in again, a new sign-up request will be sent to your teacher for approval.</p>
        <button className="btn-primary mt-6" onClick={dismissRemoved}>
          OK
        </button>
      </FullScreen>
    );
  }
  if (user === undefined) return <Splash />;
  if (user === null) return <SignIn />;
  if (profile === undefined) {
    return (
      <FullScreen>
        {profileError ? (
          <>
            <p className="mb-4 text-red-700">Could not load your account: {profileError.message}</p>
            <button className="btn-secondary" onClick={() => signOut()}>
              Sign out
            </button>
          </>
        ) : (
          <Spinner label={navigator.onLine ? 'Setting up your account…' : 'Waiting for connection…'} />
        )}
      </FullScreen>
    );
  }
  if (!profile) return <Spinner />;
  if (profile.status === 'pending' && !profile.signupComplete) return <Signup profile={profile} />;
  if (profile.status !== 'active') return <Waiting profile={profile} />;
  if (isAdmin)
    return (
      <Suspense fallback={<Splash />}>
        <AdminRoutes />
      </Suspense>
    );
  return (
    <StudentDataProvider uid={profile.id}>
      <StudentRoutes />
    </StudentDataProvider>
  );
}

export default function App() {
  if (configMissing) return <ConfigMissing />;
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || '/'}>
      <SessionProvider>
        <DialogProvider>
          <UndoProvider>
            <UpdatePrompt />
            <Gate />
          </UndoProvider>
        </DialogProvider>
      </SessionProvider>
    </BrowserRouter>
  );
}

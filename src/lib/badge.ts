/**
 * The number on the app's Home Screen icon: how many of today's mamoolaat are still unmarked.
 *
 * Uses the Badging API (navigator.setAppBadge). It works for the installed app on iPhone/iPad
 * (iOS 16.4+, once notifications are allowed) and on desktop Chrome/Edge. Android Chrome
 * doesn't support it (its notification dots do that job), so everything here is a no-op there.
 *
 * The page keeps the badge current while the app is open, and saves a small record of it
 * (today's count and tomorrow's) in Cache Storage. The service worker reads that record on
 * every push, so the badge moves on to the new day even if the app isn't opened.
 *
 * This module is shared by the page and the service worker, so it only uses APIs both have.
 */
import { todayIn } from './dates';

const CACHE = 'mamulaat-badge';
const KEY = '/__badge-state'; // only ever a cache key, never fetched

export interface BadgeState {
  /** Project timezone, so the service worker can tell which day it is. */
  tz: string;
  day: string;
  /** Mamoolaat scheduled for `day` that aren't marked yet. */
  remaining: number;
  nextDay: string;
  /** Mamoolaat scheduled for `nextDay` (none are marked yet). */
  nextScheduled: number;
}

interface BadgeNavigator {
  setAppBadge?: (n?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}

const nav = () => (typeof navigator === 'undefined' ? {} : (navigator as unknown as BadgeNavigator));

export const badgeSupported = () => typeof nav().setAppBadge === 'function';

async function show(n: number) {
  const b = nav();
  try {
    if (n > 0) await b.setAppBadge?.(n);
    else await b.clearAppBadge?.();
  } catch {
    // Not allowed (e.g. iOS before notifications are turned on): nothing to do.
  }
}

/** The badge a saved record calls for at `now`; null when the record is about another day. */
export function badgeFor(state: BadgeState, now: Date = new Date()): number | null {
  const today = todayIn(state.tz, now);
  if (today === state.day) return state.remaining;
  if (today === state.nextDay) return state.nextScheduled;
  return null;
}

/** Page: show the count now and save it for the service worker. */
export async function setBadge(state: BadgeState) {
  if (!badgeSupported()) return;
  await show(state.remaining);
  try {
    const c = await caches.open(CACHE);
    await c.put(KEY, new Response(JSON.stringify(state), { headers: { 'content-type': 'application/json' } }));
  } catch {
    // Cache Storage unavailable (private mode): the badge still updates while the app is open.
  }
}

/** Service worker: bring the badge up to date from the saved record (e.g. after midnight). */
export async function refreshBadge(now: Date = new Date()) {
  if (!badgeSupported()) return;
  try {
    const res = await (await caches.open(CACHE)).match(KEY);
    if (!res) return;
    const n = badgeFor((await res.json()) as BadgeState, now);
    // Older than tomorrow: the app hasn't been opened for days, so the exact count isn't known.
    // A plain badge (no number) still says "something to log".
    if (n === null) await nav().setAppBadge?.();
    else await show(n);
  } catch {
    // ignore
  }
}

/** Sign-out: remove the badge and the saved record, so the next person on this device starts clean. */
export async function clearBadge() {
  await show(0);
  try {
    await caches.delete(CACHE);
  } catch {
    // ignore
  }
}

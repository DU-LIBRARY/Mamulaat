import { describe, expect, it } from 'vitest';
import { badgeFor, type BadgeState } from '../../src/lib/badge';

const state: BadgeState = { tz: 'Europe/London', day: '2026-12-01', remaining: 2, nextDay: '2026-12-02', nextScheduled: 5 };

describe('app badge', () => {
  it("shows today's unmarked count on the same day", () => {
    expect(badgeFor(state, new Date('2026-12-01T22:00:00Z'))).toBe(2);
  });
  it("moves on to tomorrow's full count after midnight in the project timezone", () => {
    expect(badgeFor(state, new Date('2026-12-02T00:30:00Z'))).toBe(5);
  });
  it('uses the project timezone, not UTC', () => {
    // 23:30 UTC on 1 Dec is already 2 Dec in Karachi (UTC+5).
    expect(badgeFor({ ...state, tz: 'Asia/Karachi' }, new Date('2026-12-01T23:30:00Z'))).toBe(5);
  });
  it('gives no count when the record is older than tomorrow', () => {
    expect(badgeFor(state, new Date('2026-12-04T12:00:00Z'))).toBeNull();
  });
});

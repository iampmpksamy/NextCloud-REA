/** When backups run, and which ones stay. Pure functions, so that every odd date can be tested. */

export const SCHEDULE_SETTING = 'backup_schedule';
/** How the last restore into a copy ended. Forgotten when another backup disk is chosen. */
export const TESTED_SETTING = 'restore_tested';
export interface RestoreTest {
  at: string;
  ok: boolean;
  text: string | null;
  /** The last one that worked, also after others failed. Missing in notes of earlier versions. */
  passedAt?: string | null;
}
export const passedAt = (t: RestoreTest | null) => t?.passedAt ?? (t?.ok ? t.at : null);

export interface Schedule {
  enabled: boolean;
  /** Hour of the day in this time zone, 0 to 23. */
  hour: number;
  timeZone: string;
  /** Since when, so that a warning does not come before the first night. */
  since: string;
}

const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** No complete backup for this long is worth a warning. */
export const WARN_AFTER = 48 * HOUR;
/** Longer than the warning, so that one missed night, and a slow backup after it, never stop anybody. */
export const LIMIT_AFTER = 72 * HOUR;
/** A complete restore into a copy, which also reads every file of the server. */
export const TEST_EVERY = 30 * DAY;
export const TEST_LATE = 40 * DAY;
export const CHECK_EVERY = 7 * DAY;
const RETRY_AFTER = HOUR;

/** The last moment at which a backup should have begun. Looks in steps of 15 minutes, because some time zones are not whole hours. */
export function lastSlot(now: Date, s: Pick<Schedule, 'hour' | 'timeZone'>): Date {
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: s.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const wanted = `${String(s.hour).padStart(2, '0')}:00`;
  const start = Math.floor(now.getTime() / (15 * MINUTE)) * 15 * MINUTE;
  for (let back = 0; back <= 26 * 4; back += 1) {
    const t = new Date(start - back * 15 * MINUTE);
    if (clock.format(t) === wanted) return t;
  }
  // The night when the clock jumps over this hour
  return new Date(start - DAY);
}

export function nextSlot(now: Date, s: Pick<Schedule, 'hour' | 'timeZone'>): Date {
  for (let ahead = 1; ahead <= 26 * 4; ahead += 1) {
    const slot = lastSlot(new Date(now.getTime() + ahead * 15 * MINUTE), s);
    if (slot > now) return slot;
  }
  return new Date(now.getTime() + DAY);
}

/** A clock that was wrong once leaves times in the future. They say nothing. */
export const isPast = (t: Date, now: Date) => t.getTime() <= now.getTime() + 5 * MINUTE;
/** After this many interruptions in a row it waits, because something ends every backup. */
export const MANY_INTERRUPTIONS = 3;

/** Also after the machine was off at that hour, and again an hour after a failure. */
export function isDue(now: Date, s: Schedule, last: { startedAt: Date; ok: boolean; interruptions: number } | null): boolean {
  if (!s.enabled) return false;
  const slot = lastSlot(now, s);
  const since = new Date(s.since);
  if (isPast(since, now) && slot < since) return false;
  if (!last || !isPast(last.startedAt, now) || last.startedAt < slot) return true;
  if (last.ok) return false;
  return (last.interruptions > 0 && last.interruptions < MANY_INTERRUPTIONS) || now.getTime() - last.startedAt.getTime() >= RETRY_AFTER;
}

export interface Kept {
  name: string;
  createdAt: Date;
  /** Nothing unreadable, nothing found damaged. */
  complete: boolean;
  /** Was complete once, and lacks a few files now. The next backup may heal it. */
  damaged?: boolean;
}

function weekOf(d: Date): string {
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7)); // Monday
  return day.toISOString().slice(0, 10);
}

/**
 * Keeps the newest complete backup of each of the last 7 days, 4 weeks and 12 months that have one.
 * They are counted by what is there, not by the calendar: after a long pause nothing disappears
 * only because time went by. Incomplete ones stay for a week, and as long as there is nothing better.
 *
 * Content is stored once, so one damaged file concerns every backup that names it. That must not cost
 * the whole history: a damaged one keeps its place, next to the newest undamaged one of that time.
 */
export function toRemove(all: Kept[], now: Date): string[] {
  const newest = [...all].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const complete = newest.filter((b) => b.complete);
  if (!complete.length) return [];
  const stay = new Set<string>();
  for (const [count, period] of [
    [7, (d: Date) => d.toISOString().slice(0, 10)],
    [4, weekOf],
    [12, (d: Date) => d.toISOString().slice(0, 7)]
  ] as const) {
    for (const some of [complete, newest.filter((b) => b.complete || b.damaged)]) {
      const seen = new Set<string>();
      for (const b of some) {
        const p = period(b.createdAt);
        if (seen.has(p) || seen.size >= count) continue;
        seen.add(p);
        stay.add(b.name);
      }
    }
  }
  for (const b of newest) if (!b.complete && now.getTime() - b.createdAt.getTime() < 7 * DAY) stay.add(b.name);
  return newest.filter((b) => !stay.has(b.name)).map((b) => b.name);
}

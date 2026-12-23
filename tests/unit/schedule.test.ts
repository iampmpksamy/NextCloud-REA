import { describe, expect, it } from 'vitest';
import { DAY, HOUR, isDue, type Kept, lastSlot, nextSlot, toRemove } from '../../apps/api/src/modules/backup/schedule';

const at = (iso: string) => new Date(iso);
const india = { hour: 2, timeZone: 'Asia/Kolkata' };
const berlin = { hour: 2, timeZone: 'Europe/Berlin' };

describe('When a backup runs', () => {
  it('follows the clock on the wall, also in time zones with half hours', () => {
    expect(lastSlot(at('2026-12-23T20:29:00Z'), india)).toEqual(at('2026-12-22T20:30:00Z'));
    expect(lastSlot(at('2026-12-23T20:30:00Z'), india)).toEqual(at('2026-12-23T20:30:00Z'));
    expect(nextSlot(at('2026-12-23T20:30:00Z'), india)).toEqual(at('2026-12-24T20:30:00Z'));
    expect(nextSlot(at('2026-12-23T10:00:00Z'), { hour: 5, timeZone: 'Asia/Kathmandu' })).toEqual(at('2026-12-23T23:15:00Z'));
    expect(lastSlot(at('2026-12-23T00:05:00Z'), { hour: 0, timeZone: 'UTC' })).toEqual(at('2026-12-23T00:00:00Z'));
  });

  it('misses no night when the clock is changed, and has one backup in each', () => {
    for (const [from, days] of [['2027-03-26T12:00:00Z', 5], ['2026-10-23T12:00:00Z', 5]] as const) {
      const schedule = { ...berlin, enabled: true, since: from };
      let last: { startedAt: Date; ok: boolean; interruptions: number } | null = null;
      const runs: Date[] = [];
      for (let t = at(from).getTime(); t < at(from).getTime() + days * DAY; t += 5 * 60_000) {
        const now = new Date(t);
        if (isDue(now, schedule, last)) {
          runs.push(now);
          last = { startedAt: now, ok: true, interruptions: 0 };
        }
      }
      expect(runs.length, from).toBeGreaterThanOrEqual(days);
      expect(runs.length, from).toBeLessThanOrEqual(days + 1);
      for (let i = 1; i < runs.length; i += 1) expect(runs[i]!.getTime() - runs[i - 1]!.getTime()).toBeLessThanOrEqual(27 * HOUR); // The night without 2 o'clock
    }
  });

  it('catches up after the machine was off, and tries again an hour after a failure', () => {
    const s = { ...india, enabled: true, since: '2026-12-01T00:00:00Z' };
    const slot = at('2026-12-23T20:30:00Z');
    const later = (minutes: number) => new Date(slot.getTime() + minutes * 60_000);
    const run = (minutes: number, ok: boolean, interruptions = 0) => ({ startedAt: later(minutes), ok, interruptions });
    expect(isDue(later(600), s, run(-1440, true))).toBe(true); // On again at noon
    expect(isDue(later(600), s, run(0, true))).toBe(false);
    expect(isDue(later(30), s, run(0, false))).toBe(false);
    expect(isDue(later(60), s, run(0, false))).toBe(true);
    expect(isDue(later(1), s, run(0, false, 1))).toBe(true); // Interrupted by a restart: at once
    expect(isDue(later(1), s, run(0, false, 3))).toBe(false); // Again and again: something is wrong
    expect(isDue(later(61), s, run(0, false, 3))).toBe(true);
    expect(isDue(later(1), { ...s, enabled: false }, null)).toBe(false);
    expect(isDue(later(1), { ...s, since: later(0.5).toISOString() }, null)).toBe(false); // Turned on just now: first tonight
    expect(isDue(later(1441), { ...s, since: later(0.5).toISOString() }, null)).toBe(true);
  });

  it('is not stopped by a clock that was once in the future', () => {
    const s = { ...india, enabled: true, since: '2026-12-01T00:00:00Z' };
    const now = at('2026-12-23T21:00:00Z');
    expect(isDue(now, s, { startedAt: at('2031-01-01T00:00:00Z'), ok: true, interruptions: 0 })).toBe(true);
    expect(isDue(now, { ...s, since: '2031-01-01T00:00:00Z' }, null)).toBe(true);
  });
});

describe('Which backups stay', () => {
  const daily = (days: number, end = '2026-12-23T20:30:00Z'): Kept[] =>
    Array.from({ length: days }, (_, i) => ({ name: `d${i}`, createdAt: new Date(at(end).getTime() - i * DAY), complete: true }));
  const staying = (all: Kept[], now = at('2026-12-23T21:00:00Z')) => {
    const gone = new Set(toRemove(all, now));
    return all.filter((b) => !gone.has(b.name));
  };

  it('are 7 days, 4 weeks and 12 months after two years of daily backups', () => {
    const left = staying(daily(730));
    expect(left.slice(0, 7).map((b) => b.name)).toEqual(['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6']);
    expect(left.length).toBeGreaterThanOrEqual(19);
    expect(left.length).toBeLessThanOrEqual(23);
    expect(new Set(left.map((b) => b.createdAt.toISOString().slice(0, 7))).size).toBe(12);
    // The same result when it is tidied every day
    let kept: Kept[] = [];
    for (const b of daily(400).reverse()) kept = staying([b, ...kept], b.createdAt);
    expect(kept.length).toBeLessThanOrEqual(23);
    expect(new Set(kept.map((b) => b.createdAt.toISOString().slice(0, 7))).size).toBe(12);
  });

  it('do not disappear only because time went by', () => {
    const old = daily(10, '2024-01-10T00:00:00Z');
    expect(staying(old).length).toBeGreaterThanOrEqual(7);
    expect(staying(old).map((b) => b.name)).toContain('d0');
  });

  it('include every good one while the new ones are bad', () => {
    const mixed = daily(30).map((b, i) => ({ ...b, complete: i > 9 }));
    const left = staying(mixed);
    expect(left.filter((b) => b.complete).length).toBeGreaterThanOrEqual(7);
    expect(left.map((b) => b.name)).toContain('d10');
    expect(staying(daily(30).map((b) => ({ ...b, complete: false })))).toHaveLength(30); // Nothing better: all stay
  });
});

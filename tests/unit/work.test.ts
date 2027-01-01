import { describe, expect, it } from 'vitest';
import { escape, line, param, read, split, textOf, unescape, write } from '../../apps/api/src/modules/work/lines';
import { expand, readRule } from '../../apps/api/src/modules/work/rules';
import { isZone, readDuration, readWall, toMoment, toWall, writeWall } from '../../apps/api/src/modules/work/zones';
import { plusDays, plusMonths, monday } from '../../apps/web/src/app/features/calendar/dates';

const wall = (t: string) => Date.parse(`${t.length === 10 ? `${t}T09:00` : t}Z`);
/** The dates, from 2 September 1997, 9:00, as in the examples of RFC 5545. */
const days = (rule: string, start = '1997-09-02', until = '2030-01-01', most = 100) =>
  expand(wall(start), readRule(rule)!, wall(start), wall(until), { steps: 100_000, startCounts: false }).times.slice(0, most).map((t) => new Date(t).toISOString().slice(0, 10));

describe('Repeating, as in the examples of RFC 5545', () => {
  it.each([
    ['FREQ=DAILY;COUNT=3', ['1997-09-02', '1997-09-03', '1997-09-04']],
    ['FREQ=DAILY;INTERVAL=10;COUNT=3', ['1997-09-02', '1997-09-12', '1997-09-22']],
    ['FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=TU,TH;COUNT=5', ['1997-09-02', '1997-09-04', '1997-09-16', '1997-09-18', '1997-09-30']],
    ['FREQ=MONTHLY;COUNT=3;BYDAY=-2MO', ['1997-09-22', '1997-10-20', '1997-11-17']],
    ['FREQ=MONTHLY;BYMONTHDAY=-3;COUNT=3', ['1997-09-28', '1997-10-29', '1997-11-28']],
    ['FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13;COUNT=3', ['1998-02-13', '1998-03-13', '1998-11-13']],
    ['FREQ=MONTHLY;COUNT=3;BYDAY=TU,WE,TH;BYSETPOS=3', ['1997-09-04', '1997-10-07', '1997-11-06']],
    ['FREQ=YEARLY;COUNT=3;BYMONTH=6,7', ['1998-06-02', '1998-07-02', '1999-06-02']]
  ])('%s', (rule, expected) => {
    expect(days(rule)).toEqual(expected);
  });

  it('leaves out days that a month does not have', () => {
    expect(days('FREQ=MONTHLY;COUNT=3', '2027-01-31')).toEqual(['2027-01-31', '2027-03-31', '2027-05-31']);
    expect(days('FREQ=YEARLY;COUNT=2', '2024-02-29', '2040-01-01')).toEqual(['2024-02-29', '2028-02-29']);
  });

  it('does not run for ever', () => {
    const budget = { steps: 1000, startCounts: false };
    const { times, cut } = expand(wall('2027-01-01'), readRule('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30')!, wall('2027-01-01'), Infinity, budget);
    expect([times, cut]).toEqual([[], true]);
  });
});

describe('Time zones', () => {
  it('know summer time, and days on which an hour is missing or comes twice', () => {
    expect(new Date(toMoment(wall('2026-07-01T09:00'), 'Europe/Berlin')).toISOString()).toBe('2026-07-01T07:00:00.000Z');
    expect(new Date(toMoment(wall('2026-12-01T09:00'), 'Europe/Berlin')).toISOString()).toBe('2026-12-01T08:00:00.000Z');
    // 2:30 does not exist on this day, so it is moved to after the gap
    expect(new Date(toMoment(wall('2026-03-29T02:30'), 'Europe/Berlin')).toISOString()).toBe('2026-03-29T01:30:00.000Z');
    // And here it comes twice: the first one
    expect(new Date(toMoment(wall('2026-10-25T02:30'), 'Europe/Berlin')).toISOString()).toBe('2026-10-25T00:30:00.000Z');
    expect(toWall(Date.parse('2027-01-01T00:00:00Z'), 'Asia/Kolkata')).toBe(wall('2027-01-01T05:30'));
    expect([isZone('Asia/Kolkata'), isZone('Mars/Base'), isZone('../etc')]).toEqual([true, false, false]);
  });
  it('read and write times', () => {
    expect(readWall('20270104T101500Z')).toBe(wall('2027-01-04T10:15'));
    expect(readWall('20270230')).toBeNull();
    expect(writeWall(wall('2027-01-04T10:15'))).toBe('20270104T101500');
    expect([readDuration('PT1H30M'), readDuration('-P1D'), readDuration('P2W'), readDuration('x')]).toEqual([5_400_000, -86_400_000, 1_209_600_000, null]);
  });
});

describe('Lines of iCalendar and vCard', () => {
  it('come back as they were, and no line is too long', () => {
    const long = 'Zoë 🏔️ '.repeat(40);
    const text = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-OWN;X-A="a;b:c":kept\r\nBEGIN:VEVENT\r\nSUMMARY:${escape(long)}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
    const out = write(read(text));
    expect(out.split('\r\n').every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
    expect(write(read(out))).toBe(out);
    const event = read(out).content.find((c) => 'content' in c)!;
    expect(textOf(event as never, 'SUMMARY')).toBe(long);
    expect(param(line(read(out), 'X-OWN'), 'X-A')).toBe('a;b:c');
  });
  it('mark what has a meaning', () => {
    expect(escape('a;b,c\\d\ne')).toBe('a\\;b\\,c\\\\d\\ne');
    expect(unescape(escape('a;b,c\\d\ne'))).toBe('a;b,c\\d\ne');
    expect(split('a\\,b,c', ',')).toEqual(['a,b', 'c']);
    for (const bad of ['', 'BEGIN:VCALENDAR', 'BEGIN:A\r\nEND:B', 'END:A']) expect(() => read(bad), bad).toThrow();
  });
});

describe('Dates of the calendar page', () => {
  it('go over the ends of months and years', () => {
    expect([plusDays('2026-12-31', 1), plusMonths('2027-01-31', 1), monday('2027-01-03'), monday('2027-01-04')]).toEqual(['2027-01-01', '2027-02-28', '2026-12-28', '2027-01-04']);
  });
});

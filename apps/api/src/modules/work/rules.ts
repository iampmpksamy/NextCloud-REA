/**
 * Repeating by RFC 5545, section 3.3.10. It counts in times of the clock, so "every day at nine" stays at nine when the
 * clocks change. Every unit of the frequency is looked at by itself: without a count, far years are reached at once.
 */
const DAY = 86_400_000;
const FREQUENCIES = ['SECONDLY', 'MINUTELY', 'HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const;
export type Frequency = (typeof FREQUENCIES)[number];
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

export interface Rule {
  freq: Frequency;
  interval: number;
  count: number | null;
  /** As it stands there. Whether it is a moment or a time of the clock depends on the start. */
  until: string | null;
  second: number[];
  minute: number[];
  hour: number[];
  /** `n`: the how manieth of the month or year, from its end if negative. 0: all. */
  day: Array<{ n: number; day: number }>;
  monthDay: number[];
  yearDay: number[];
  week: number[];
  month: number[];
  position: number[];
  weekStart: number;
}

/** Null: there is none, or it cannot be read. */
export function readRule(value: string | undefined): Rule | null {
  if (!value) return null;
  const has = new Map(value.toUpperCase().split(';').filter(Boolean).map((p) => p.split('=', 2) as [string, string]));
  const numbers = (key: string, low: number, high: number, negative = false) =>
    [...new Set((has.get(key) ?? '').split(',').filter(Boolean).map(Number))].filter((n) => Number.isInteger(n) && ((n >= low && n <= high) || (negative && n <= -1 && n >= -high))).slice(0, 400);
  const freq = has.get('FREQ') as Frequency;
  const whole = (key: string) => (/^\d{1,9}$/.test(has.get(key) ?? '') ? Number(has.get(key)) : null);
  if (!FREQUENCIES.includes(freq)) return null;
  return {
    freq,
    interval: Math.max(1, whole('INTERVAL') ?? 1),
    count: whole('COUNT'),
    until: has.get('UNTIL') ?? null,
    second: numbers('BYSECOND', 0, 59),
    minute: numbers('BYMINUTE', 0, 59),
    hour: numbers('BYHOUR', 0, 23),
    day: [...(has.get('BYDAY') ?? '').matchAll(/([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)/g)].slice(0, 100).map((m) => ({ n: Number(m[1] ?? 0), day: DAYS.indexOf(m[2]!) })),
    monthDay: numbers('BYMONTHDAY', 1, 31, true),
    yearDay: numbers('BYYEARDAY', 1, 366, true),
    week: numbers('BYWEEKNO', 1, 53, true),
    month: numbers('BYMONTH', 1, 12),
    position: numbers('BYSETPOS', 1, 366, true),
    weekStart: Math.max(0, DAYS.indexOf(has.get('WKST') ?? 'MO'))
  };
}

const utc = (year: number, month: number, day: number) => {
  const d = new Date(0);
  d.setUTCFullYear(year, month, day);
  return d.getTime();
};
const mod = (a: number, b: number) => ((a % b) + b) % b;
const weekday = (day: number) => new Date(day).getUTCDay();
/** The first day of its week. */
const weekOf = (day: number, start: number) => day - mod(weekday(day) - start, 7) * DAY;
/** The first day of week 1: the first week with four days in the year. */
const firstWeek = (year: number, start: number) => weekOf(utc(year, 0, 4), start);

export interface Expanded {
  times: number[];
  /** There are more, but it took too long to find them. */
  cut: boolean;
}

/**
 * All times that are not before `from` and not after `to`. The start always counts as the first, also if the rule does
 * not fit it. `budget.steps` is what may still be looked at, and is counted down: a rule can be written so that it never
 * fits, and the next one should not get the same time again.
 */
export function expand(start: number, rule: Rule, from: number, to: number, budget: { steps: number; startCounts?: boolean }, until = Infinity): Expanded {
  const times: number[] = [];
  const first = new Date(start);
  const [startDay, clock] = [Math.floor(start / DAY) * DAY, mod(start, DAY)];
  const end = Math.min(to, until);
  let [left, last] = [rule.count ?? Infinity, -Infinity];
  const take = (t: number): boolean => {
    if (t > end || left <= 0) return false;
    if (t === last) return true;
    last = t;
    left -= 1;
    if (t >= from) {
      times.push(t);
      budget.steps -= 1;
    }
    return true;
  };
  const counts = budget.startCounts !== false;
  if (counts && !take(start)) return { times, cut: false };
  const later = (t: number) => (counts ? t > start : t >= start);
  const unit = { SECONDLY: 1000, MINUTELY: 60_000, HOURLY: 3_600_000, DAILY: DAY, WEEKLY: 7 * DAY, MONTHLY: 28 * DAY, YEARLY: 365 * DAY }[rule.freq];
  const week = weekOf(startDay, rule.weekStart);
  // Without a count nothing has to be known about earlier times
  const skipped = rule.count === null && from > start ? Math.max(0, Math.floor((from - start) / (unit * (rule.freq === 'MONTHLY' ? 31 / 28 : rule.freq === 'YEARLY' ? 366 / 365 : 1)) / rule.interval) - 1) : 0;
  for (let i = skipped; ; i += 1) {
    if ((budget.steps -= 1) < 0) return { times, cut: true };
    const n = i * rule.interval;
    let begin: number;
    let found: number[] = [];
    if (rule.freq === 'YEARLY') {
      const year = first.getUTCFullYear() + n;
      if (year > 9999) break;
      begin = Math.min(utc(year, 0, 1), rule.week.length ? firstWeek(year, rule.weekStart) : Infinity);
      found = daysOfYear(rule, year, first);
    } else if (rule.freq === 'MONTHLY') {
      begin = utc(first.getUTCFullYear(), first.getUTCMonth() + n, 1);
      const at = new Date(begin);
      if (at.getUTCFullYear() > 9999) break;
      if (!rule.month.length || rule.month.includes(at.getUTCMonth() + 1)) found = daysOfMonth(rule, at.getUTCFullYear(), at.getUTCMonth(), first.getUTCDate());
    } else if (rule.freq === 'WEEKLY') {
      begin = week + n * unit;
      const wanted = rule.day.length ? rule.day.map((d) => d.day) : [weekday(startDay)];
      for (let d = 0; d < 7; d += 1) if (wanted.includes(weekday(begin + d * DAY)) && inMonth(rule, begin + d * DAY)) found.push(begin + d * DAY);
    } else if (rule.freq === 'DAILY') {
      begin = startDay + n * DAY;
      if (fits(rule, begin)) found = [begin];
    } else {
      begin = Math.floor(start / unit) * unit + n * unit;
      const day = Math.floor(begin / DAY) * DAY;
      const hour = mod(begin, DAY) / 3_600_000;
      if (!fits(rule, day) || (rule.hour.length && !rule.hour.includes(Math.floor(hour)))) {
        if (begin > end) break;
        continue;
      }
      const minutes = rule.freq === 'HOURLY' ? (rule.minute.length ? rule.minute : [first.getUTCMinutes()]) : [Math.floor(mod(begin, 3_600_000) / 60_000)];
      const seconds = rule.freq === 'SECONDLY' ? [Math.floor(mod(begin, 60_000) / 1000)] : rule.second.length ? rule.second : [first.getUTCSeconds()];
      const fit = (list: number[], value: number) => !list.length || list.includes(value);
      const set = minutes.filter((m) => fit(rule.minute, m)).flatMap((m) => seconds.filter((s) => fit(rule.second, s)).map((s) => day + Math.floor(hour) * 3_600_000 + m * 60_000 + s * 1000));
      if ((budget.steps -= Math.floor(set.length / 10)) < 0) return { times, cut: true };
      const sorted = pick(rule, [...new Set(set)].sort((a, b) => a - b));
      let on = begin <= end;
      for (const t of sorted) if (later(t) && !take(t)) on = false;
      if (!on) break;
      continue;
    }
    if (begin > end) break;
    const [h, m, s] = [rule.hour, rule.minute, rule.second].map((l) => [...new Set(l)].sort((a, b) => a - b)) as [number[], number[], number[]];
    // Before they are made: 86,400 times on each day are possible
    budget.steps -= Math.floor((found.length * (h.length || 1) * (m.length || 1) * (s.length || 1)) / 10);
    if (budget.steps < 0) return { times, cut: true };
    const clocks = h.length || m.length || s.length
      ? (h.length ? h : [first.getUTCHours()]).flatMap((a) => (m.length ? m : [first.getUTCMinutes()]).flatMap((b) => (s.length ? s : [first.getUTCSeconds()]).map((c) => ((a * 60 + b) * 60 + c) * 1000)))
      : [clock];
    const set = pick(rule, [...new Set(found)].sort((a, b) => a - b).flatMap((d) => clocks.map((c) => d + c)));
    let on = true;
    for (const t of set) if (later(t) && !take(t)) on = false;
    if (!on) break;
  }
  return { times, cut: false };
}

function pick(rule: Rule, set: number[]): number[] {
  if (!rule.position.length) return set;
  const at = new Set(rule.position.map((p) => (p > 0 ? p - 1 : set.length + p)));
  return set.filter((_, i) => at.has(i));
}

const inMonth = (rule: Rule, day: number) => !rule.month.length || rule.month.includes(new Date(day).getUTCMonth() + 1);
const lengthOf = (year: number, month: number) => new Date(utc(year, month + 1, 0)).getUTCDate();

/** As a limit: for frequencies of a day or less. */
function fits(rule: Rule, day: number): boolean {
  const d = new Date(day);
  const [year, month, date] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];
  if (!inMonth(rule, day)) return false;
  if (rule.day.length && !rule.day.some((w) => w.day === d.getUTCDay())) return false;
  if (rule.monthDay.length && !rule.monthDay.some((m) => date === (m > 0 ? m : lengthOf(year, month) + 1 + m))) return false;
  const length = (utc(year + 1, 0, 1) - utc(year, 0, 1)) / DAY;
  return !rule.yearDay.length || rule.yearDay.some((y) => (day - utc(year, 0, 1)) / DAY + 1 === (y > 0 ? y : length + 1 + y));
}

/** The weekdays of `BYDAY` from `begin` to before `end`, counted in this stretch. */
function weekdays(rule: Rule, begin: number, end: number): number[] {
  return rule.day.flatMap(({ n, day }) => {
    const all: number[] = [];
    for (let d = begin + mod(day - weekday(begin), 7) * DAY; d < end; d += 7 * DAY) all.push(d);
    return n === 0 ? all : all.slice(n > 0 ? n - 1 : n, n > 0 ? n : n + 1 || undefined);
  });
}

function daysOfMonth(rule: Rule, year: number, month: number, date: number): number[] {
  const length = lengthOf(year, month);
  const dates = rule.monthDay.length ? rule.monthDay.map((m) => (m > 0 ? m : length + 1 + m)) : rule.day.length ? null : [date];
  const byDate = dates?.filter((d) => d >= 1 && d <= length).map((d) => utc(year, month, d)) ?? null;
  const byWeekday = rule.day.length ? weekdays(rule, utc(year, month, 1), utc(year, month + 1, 1)) : null;
  return byDate && byWeekday ? byDate.filter((d) => byWeekday.includes(d)) : (byDate ?? byWeekday)!;
}

function daysOfYear(rule: Rule, year: number, first: Date): number[] {
  const [begin, end] = [utc(year, 0, 1), utc(year + 1, 0, 1)];
  let found: number[] | null = null;
  const also = (days: number[]) => (found = found ? found.filter((d) => days.includes(d)) : days);
  if (rule.yearDay.length) also(rule.yearDay.map((y) => (y > 0 ? begin + (y - 1) * DAY : end + y * DAY)).filter((d) => d >= begin && d < end));
  if (rule.week.length) {
    const [one, next] = [firstWeek(year, rule.weekStart), firstWeek(year + 1, rule.weekStart)];
    const starts = rule.week.map((w) => (w > 0 ? one + (w - 1) * 7 * DAY : next + w * 7 * DAY)).filter((w) => w >= one && w < next);
    const wanted = rule.day.length ? rule.day.map((d) => d.day) : rule.yearDay.length || rule.monthDay.length ? [0, 1, 2, 3, 4, 5, 6] : [first.getUTCDay()];
    also(starts.flatMap((w) => [0, 1, 2, 3, 4, 5, 6].map((d) => w + d * DAY)).filter((d) => wanted.includes(weekday(d))));
    if (rule.month.length) found = found!.filter((d) => inMonth(rule, d));
    if (rule.monthDay.length) found = found!.filter((d) => fits({ ...rule, day: [], yearDay: [] }, d));
    return found!;
  }
  if (rule.month.length || rule.monthDay.length) {
    const months = rule.month.length ? rule.month.map((m) => m - 1) : rule.yearDay.length || rule.monthDay.length ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] : [first.getUTCMonth()];
    if (rule.yearDay.length) return found!.filter((d) => fits({ ...rule, yearDay: [] }, d));
    // "The last Friday" is the one of the year where no month is named
    if (!rule.month.length && rule.day.length) return also(months.flatMap((m) => daysOfMonth({ ...rule, day: [] }, year, m, 1))).filter((d) => weekdays(rule, begin, end).includes(d));
    return also(months.flatMap((m) => daysOfMonth(rule, year, m, first.getUTCDate())));
  }
  if (rule.day.length) return also(weekdays(rule, begin, end));
  return found ?? daysOfMonth(rule, year, first.getUTCMonth(), first.getUTCDate());
}

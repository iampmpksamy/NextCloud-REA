import crypto from 'node:crypto';
import { BadText, escape, isPart, type Line, line, lines, make, param, type Part, parts, read, set, setText, textOf, write } from './lines';
import { expand, readRule, type Rule } from './rules';
import { DAY, describe, MINUTE, named, readDuration, readTime, sameTime, type Time, toMoment, UTC, type Wall, writeWall, type Zone, zonesOf } from './zones';

/** One event or task as it is stored: with all its exceptions, and with everything that only other programs know. */
export interface Item {
  root: Part;
  kind: 'event' | 'task';
  uid: string;
  /** The one that repeats. Missing if a program knows only some of the dates, for example from an invitation. */
  master: Part | null;
  /** Dates that differ from the rest. */
  exceptions: Part[];
  zoneOf: (id: string | undefined) => Zone;
}
const KINDS: Record<string, Item['kind']> = { VEVENT: 'event', VTODO: 'task' };

export function readItem(text: string): Item {
  const root = read(text);
  if (root.name !== 'VCALENDAR') throw new BadText('This is no calendar entry.');
  const all = parts(root).filter((p) => p.name !== 'VTIMEZONE');
  const kind = KINDS[all[0]?.name ?? ''];
  if (!kind || all.some((p) => p.name !== all[0]!.name)) throw new BadText('Only events and tasks can be kept here, one in each file.');
  const uid = line(all[0]!, 'UID')?.value.trim();
  if (!uid || uid.length > 1000 || all.some((p) => line(p, 'UID')?.value.trim() !== uid)) throw new BadText('An entry needs one UID.');
  const masters = all.filter((p) => !line(p, 'RECURRENCE-ID'));
  if (masters.length > 1) throw new BadText('This is more than one entry.');
  const zoneOf = zonesOf(root);
  if (kind === 'event' && all.some((p) => !readTime(line(p, 'DTSTART'), zoneOf))) throw new BadText('An event needs a start.');
  return { root, kind, uid, master: masters[0] ?? null, exceptions: all.filter((p) => p !== masters[0]), zoneOf };
}

export interface Span {
  start: Time;
  /** In the same terms as the start, except where the end names a zone of its own. */
  end: Time;
}
/** Of a task: the time it is due is its end. Null: it has no time at all. */
export function spanOf(item: Item, part: Part): Span | null {
  const start = readTime(line(part, 'DTSTART'), item.zoneOf);
  const end = readTime(line(part, item.kind === 'event' ? 'DTEND' : 'DUE'), item.zoneOf);
  if (!start) return end && { start: end, end };
  if (end && end.day === start.day && momentOf(end) >= momentOf(start)) return { start, end };
  const length = readDuration(line(part, 'DURATION')?.value);
  return { start, end: { ...start, wall: start.wall + (length !== null && length >= 0 ? length : start.day && item.kind === 'event' ? DAY : 0) } };
}
const momentOf = (t: Time) => t.zone.toMoment(t.wall);
/** For times without a zone: those of whoever looks. */
const momentFor = (t: Time, viewer: string) => (t.zone.name === null ? toMoment(t.wall, viewer) : momentOf(t));

export const ruleOf = (part: Part): Rule | null => readRule(line(part, 'RRULE')?.value);
/** UNTIL as a time of the clock in the zone of the start. Both forms occur for both kinds of events. */
function untilOf(rule: Rule, start: Time): number {
  const t = readTime(rule.until ? { value: rule.until, params: new Map() } : undefined, () => start.zone);
  if (!t) return Infinity;
  if (t.day) return start.day ? t.wall : t.wall + DAY - 1;
  if (start.day) return Math.floor(t.wall / DAY) * DAY;
  if (t.zone.name !== 'UTC' || start.zone.name === 'UTC' || start.zone.name === null) return t.wall;
  // The offset at that moment, found from the clock: one try more, in case it changed in between
  let wall = t.wall - (start.zone.toMoment(t.wall) - t.wall);
  wall = t.wall - (start.zone.toMoment(wall) - wall);
  return wall;
}

const timesIn = (item: Item, part: Part, name: string): Time[] =>
  lines(part, name).flatMap((l) => l.value.split(',').map((v) => readTime({ value: v.split('/')[0]!, params: l.params }, item.zoneOf))).filter((t) => t !== null);

/** One entry at one date. */
export interface Occurrence {
  part: Part;
  start: Time;
  end: Time;
  /** The time it has by the rule, if it is one of several. That is how this date is named. */
  original: Time | null;
}
export interface Budget {
  steps: number;
  /** Set if something was left out. */
  cut?: boolean;
}

/** Between two moments. `viewer`: the zone in which times without a zone are meant. */
export function occurrences(item: Item, from: number, to: number, viewer: string, budget: Budget): Occurrence[] {
  const out: Occurrence[] = [];
  const add = (part: Part, start: Time, end: Time, original: Time | null) => {
    const [a, b] = [momentFor(start, viewer), momentFor(end, viewer)];
    if (a < to && (b > from || (a === b && a >= from))) out.push({ part, start, end, original });
  };
  const ids = item.exceptions.map((part) => ({ part, id: readTime(line(part, 'RECURRENCE-ID'), item.zoneOf) }));
  for (const { part, id } of ids) {
    const span = spanOf(item, part);
    if (span) add(part, span.start, span.end, id);
  }
  const master = item.master;
  const span = master && spanOf(item, master);
  if (!master || !span) return out;
  const [rule, dates] = [ruleOf(master), timesIn(item, master, 'RDATE')];
  if (!rule && !dates.length) {
    if (!ids.length) add(master, span.start, span.end, null);
    return out;
  }
  const { start } = span;
  const length = momentFor(span.end, viewer) - momentFor(start, viewer);
  const wallLength = start.day ? span.end.wall - start.wall : length;
  // Zones are at most 14 hours apart
  const [low, high] = [from - wallLength - DAY, to + DAY];
  let walls = [start.wall];
  if (rule) {
    const found = expand(start.wall, rule, low, high, budget, untilOf(rule, start));
    if (found.cut) budget.cut = true;
    walls = found.times;
  }
  const skip = [...timesIn(item, master, 'EXDATE'), ...ids.map((i) => i.id).filter((t) => t !== null)];
  const skipped = new Set(skip.map((t) => (t.day ? `d${t.wall}` : `m${momentFor(t, viewer)}`)));
  const seen = new Set<number>();
  for (const at of [...walls.map((wall) => ({ ...start, wall })), ...dates.map((t) => (t.day === start.day ? t : { ...start, wall: t.wall }))]) {
    const moment = momentFor(at, viewer);
    // Some programs name a whole day for an event that has a time
    if (seen.has(moment) || skipped.has(at.day ? `d${at.wall}` : `m${moment}`) || skipped.has(`d${Math.floor(at.wall / DAY) * DAY}`)) continue;
    seen.add(moment);
    const end = at.day ? { ...at, wall: at.wall + wallLength } : endAfter(at, length, viewer);
    add(master, at, end, at);
  }
  return out;
}
/** An event of an hour takes an hour, also in the night in which the clocks change. */
function endAfter(start: Time, length: number, viewer: string): Time {
  const end = { ...start, wall: start.wall + length };
  return momentFor(end, viewer) - momentFor(start, viewer) === length ? end : { wall: momentFor(start, viewer) + length, day: false, zone: UTC };
}

/** When the first begins and the last ends, a little too wide. Null: no time. `end` null: it never ends. */
export function boundsOf(item: Item): { start: number; end: number | null } | null {
  let [start, end] = [Infinity, -Infinity];
  for (const part of [item.master, ...item.exceptions]) {
    const span = part && spanOf(item, part);
    if (!span) continue;
    start = Math.min(start, momentOf(span.start) - DAY);
    end = Math.max(end, momentOf(span.end) + DAY);
    if (part !== item.master) continue;
    const length = span.end.wall - span.start.wall + 2 * DAY;
    for (const t of timesIn(item, part!, 'RDATE')) [start, end] = [Math.min(start, momentOf(t) - DAY), Math.max(end, momentOf(t) + length)];
    const rule = ruleOf(part!);
    if (!rule) continue;
    if (rule.until !== null) end = Math.max(end, untilOf(rule, span.start) + length);
    else if (rule.count === null) end = Infinity;
    else {
      const { times, cut } = expand(span.start.wall, rule, -Infinity, Infinity, { steps: 20_000 });
      end = cut ? Infinity : Math.max(end, times.at(-1)! + length);
    }
  }
  if (start === Infinity) return null;
  const year = (y: number) => Date.UTC(y, 0, 1);
  return { start: Math.max(start, -62_000_000_000_000), end: end >= year(9000) ? null : end };
}

// ── What people see and change ──

export const REPEATS = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' } as const;
export interface Repeat {
  every: (typeof REPEATS)[keyof typeof REPEATS];
  interval: number;
  /** Of a week, 0 is Sunday. */
  days: number[];
  /** The last day on which it may begin. */
  until: string | null;
  count: number | null;
}
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** `other`: it repeats in a way that the page cannot show. It is kept as it is. */
export function repeatOf(part: Part, start: Time): Repeat | 'other' | null {
  const text = line(part, 'RRULE')?.value;
  if (!text) return line(part, 'RDATE') ? 'other' : null;
  const rule = readRule(text);
  const keys = text.toUpperCase().split(';').map((p) => p.split('=')[0]!).filter(Boolean);
  const plain = keys.every((k) => ['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'WKST', 'BYDAY'].includes(k)) || onlyItsDate(rule, start, keys);
  const every = rule && (REPEATS as Record<string, Repeat['every'] | undefined>)[rule.freq];
  if (!rule || !every || !plain || line(part, 'RDATE') || lines(part, 'RRULE').length > 1) return 'other';
  if (rule.day.length && (every !== 'week' || rule.day.some((d) => d.n))) return 'other';
  const until = untilOf(rule, start);
  return { every, interval: rule.interval, days: [...new Set(rule.day.map((d) => d.day))].sort(), until: until === Infinity ? null : new Date(until).toISOString().slice(0, 10), count: rule.count };
}
/** `BYMONTHDAY=23` for something that begins on a 23rd says nothing new. */
function onlyItsDate(rule: Rule | null, start: Time, keys: string[]): boolean {
  const at = new Date(start.wall);
  return Boolean(rule) && keys.every((k) => ['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'WKST', 'BYMONTHDAY', 'BYMONTH'].includes(k)) && !rule!.day.length &&
    (rule!.freq === 'MONTHLY' || rule!.freq === 'YEARLY') &&
    (!keys.includes('BYMONTH') || (rule!.freq === 'YEARLY' && rule!.month.length === 1 && rule!.month[0] === at.getUTCMonth() + 1)) &&
    (!keys.includes('BYMONTHDAY') || (rule!.monthDay.length === 1 && rule!.monthDay[0] === at.getUTCDate()));
}

function ruleLine(repeat: Repeat, start: Time): Line {
  const freq = Object.entries(REPEATS).find(([, v]) => v === repeat.every)![0];
  const text = [`FREQ=${freq}`];
  if (repeat.interval > 1) text.push(`INTERVAL=${repeat.interval}`);
  if (repeat.every === 'week' && repeat.days.length) text.push(`BYDAY=${repeat.days.map((d) => WEEKDAYS[d]).join(',')}`);
  if (repeat.count !== null) text.push(`COUNT=${repeat.count}`);
  else if (repeat.until !== null) {
    const last = Date.parse(`${repeat.until}T00:00:00Z`);
    // In UTC, as the standard wants it for starts with a zone
    const clock = last + (start.wall % DAY + DAY) % DAY;
    text.push(`UNTIL=${start.day ? writeWall(last, true) : start.zone.name === null ? writeWall(clock) : `${writeWall(start.zone.toMoment(clock))}Z`}`);
  }
  return make('RRULE', text.join(';'));
}

const timeLine = (name: string, t: Time): Line =>
  t.day ? make(name, writeWall(t.wall, true), { VALUE: 'DATE' }) : t.zone.name === 'UTC' ? make(name, `${writeWall(t.wall)}Z`) : make(name, writeWall(t.wall), { TZID: t.zone.name ?? undefined });

export interface Guest {
  email: string;
  name: string;
  answer: 'yes' | 'no' | 'maybe' | 'none';
}
const ANSWERS: Record<string, Guest['answer']> = { ACCEPTED: 'yes', DECLINED: 'no', TENTATIVE: 'maybe' };
export const mailOf = (l: Line | undefined) => /^mailto:(.+)$/i.exec(l?.value.trim() ?? '')?.[1]?.toLowerCase() ?? null;
export const guestsOf = (part: Part): Guest[] => {
  const organizer = mailOf(line(part, 'ORGANIZER'));
  return lines(part, 'ATTENDEE').flatMap((l) => {
    const email = mailOf(l);
    return email && email !== organizer ? [{ email, name: param(l, 'CN') ?? '', answer: ANSWERS[param(l, 'PARTSTAT')?.toUpperCase() ?? ''] ?? 'none' }] : [];
  });
};

export interface EventChange {
  title: string;
  location: string;
  notes: string;
  start: Time;
  end: Time;
  /** `keep`: as it is. */
  repeat: Repeat | null | 'keep';
  guests: Array<{ email: string; name: string }> | 'keep';
  organizer: { email: string; name: string } | null;
}
const stamp = () => `${writeWall(Date.now())}Z`;

export function newCalendar(kind: Item['kind']): Item {
  const uid = crypto.randomUUID();
  const now = stamp();
  const part: Part = { name: kind === 'event' ? 'VEVENT' : 'VTODO', content: [make('UID', uid), make('DTSTAMP', now), make('CREATED', now)] };
  const root: Part = { name: 'VCALENDAR', content: [make('VERSION', '2.0'), make('PRODID', '-//6DAiNAS//Cloud//EN'), part] };
  return { root, kind, uid, master: part, exceptions: [], zoneOf: zonesOf(root) };
}
function touched(part: Part): void {
  set(part, 'DTSTAMP', make('DTSTAMP', stamp()));
  set(part, 'LAST-MODIFIED', make('LAST-MODIFIED', stamp()));
}
/** Other programs must not take an older state for a newer one. */
function newer(part: Part): void {
  set(part, 'SEQUENCE', make('SEQUENCE', String(Math.min(2_000_000_000, (Number.parseInt(line(part, 'SEQUENCE')?.value ?? '0', 10) || 0) + 1))));
}

/** Zones that are named have to be there, and those that nobody names any more go. */
function settleZones(item: Item): void {
  const used = new Map<string, number>();
  const look = (p: Part): void => {
    for (const l of lines(p)) {
      const id = param(l, 'TZID');
      if (id) used.set(id, Math.min(used.get(id) ?? 9999, Number(l.value.slice(0, 4)) || 2000));
    }
    parts(p).forEach(look);
  };
  parts(item.root).filter((p) => p.name !== 'VTIMEZONE').forEach(look);
  item.root.content = item.root.content.filter((c) => !isPart(c) || c.name !== 'VTIMEZONE' || used.has(line(c, 'TZID')?.value ?? ''));
  const there = new Set(parts(item.root, 'VTIMEZONE').map((p) => line(p, 'TZID')?.value));
  const first = item.root.content.findIndex(isPart);
  const more = [...used].filter(([id]) => !there.has(id) && item.zoneOf(id).name === id).map(([id, year]) => describe(id, year));
  item.root.content.splice(first, 0, ...more);
}
export function finish(item: Item): string {
  settleZones(item);
  return write(item.root);
}

function apply(part: Part, change: EventChange): void {
  setText(part, 'SUMMARY', change.title);
  setText(part, 'LOCATION', change.location);
  setText(part, 'DESCRIPTION', change.notes);
  // Word of the same notes in another form, which would now say something else
  if (line(part, 'X-ALT-DESC')) set(part, 'X-ALT-DESC', null);
  if (change.guests !== 'keep') {
    const before = new Map(lines(part, 'ATTENDEE').map((l) => [mailOf(l), l]));
    const host = mailOf(line(part, 'ORGANIZER')) ?? change.organizer?.email.toLowerCase() ?? null;
    part.content = part.content.filter((c) => isPart(c) || c.name !== 'ATTENDEE' || mailOf(c) === host);
    if (!change.guests.length) {
      part.content = part.content.filter((c) => isPart(c) || (c.name !== 'ORGANIZER' && c.name !== 'ATTENDEE'));
      return;
    }
    if (!line(part, 'ORGANIZER') && change.organizer) set(part, 'ORGANIZER', make('ORGANIZER', `mailto:${change.organizer.email}`, { CN: change.organizer.name }));
    const first = part.content.findIndex(isPart);
    part.content.splice(first < 0 ? part.content.length : first, 0, ...change.guests.map(({ email, name }) =>
      before.get(email.toLowerCase()) ?? make('ATTENDEE', `mailto:${email}`, { CN: name || undefined, ROLE: 'REQ-PARTICIPANT', PARTSTAT: 'NEEDS-ACTION', RSVP: 'TRUE' })));
  }
}
export function newEvent(change: EventChange): Item {
  const item = newCalendar('event');
  apply(item.master!, change);
  setSpan(item.master!, change.start, change.end);
  if (change.repeat && change.repeat !== 'keep') set(item.master!, 'RRULE', ruleLine(change.repeat, change.start));
  return item;
}
function setSpan(part: Part, start: Time, end: Time): void {
  set(part, 'DTSTART', timeLine('DTSTART', start));
  set(part, 'DTEND', timeLine('DTEND', end));
  set(part, 'DURATION', null);
}
/** A date was moved: what the guests have said was said about another one. */
function askAgain(part: Part): void {
  part.content = part.content.map((c) => (isPart(c) || c.name !== 'ATTENDEE' || !param(c, 'PARTSTAT') ? c : make(c.name, c.value, { ...Object.fromEntries(c.params), PARTSTAT: 'NEEDS-ACTION' })));
}
const spanChanged = (a: Span, b: { start: Time; end: Time }) => !sameTime(a.start, b.start) || !sameTime(a.end, b.end) || a.start.day !== b.start.day || a.start.zone.name !== b.start.zone.name;

export const isRepeating = (item: Item) => Boolean(item.master && (line(item.master, 'RRULE') || line(item.master, 'RDATE'))) || item.exceptions.length > 0;

/** The date with this name, or undefined. */
export function findOccurrence(item: Item, original: Time, viewer: string): Occurrence | undefined {
  const at = momentFor(original, viewer);
  const exception = item.exceptions.find((p) => {
    const id = readTime(line(p, 'RECURRENCE-ID'), item.zoneOf);
    return id && momentFor(id, viewer) === at;
  });
  if (exception) {
    const span = spanOf(item, exception)!;
    return { part: exception, ...span, original };
  }
  return occurrences({ ...item, exceptions: [] }, at, at + 1, viewer, { steps: 50_000 }).find((o) => o.original && momentFor(o.original, viewer) === at);
}

export class NotPossible extends Error {}

export function changeEvent(item: Item, change: EventChange, at: Occurrence | null, scope: 'all' | 'this', viewer: string): void {
  if (scope === 'this' && at?.original) {
    let part = at.part;
    const moved = spanChanged(at, change);
    if (part === item.master) {
      // The copy of a date holds everything except how it repeats
      part = { name: part.name, content: part.content.filter((c) => isPart(c) || !['RRULE', 'RDATE', 'EXDATE', 'EXRULE', 'CREATED'].includes(c.name)).map((c) => (isPart(c) ? structuredCopy(c) : c)) };
      set(part, 'RECURRENCE-ID', timeLine('RECURRENCE-ID', at.original));
      item.root.content.push(part);
      item.exceptions.push(part);
      setSpan(part, at.start, at.end);
    }
    apply(part, change);
    if (moved) {
      setSpan(part, change.start, change.end);
      askAgain(part);
    }
    newer(part);
    return touched(part);
  }
  const master = item.master;
  if (!master) throw new NotPossible('Only single dates of this event are known here. Change one of them.');
  const old = spanOf(item, master)!;
  const seen = at ?? { ...old, original: null, part: master };
  const before = repeatOf(master, old.start);
  const moved = spanChanged(seen, change);
  apply(master, change);
  if (moved) {
    // From the date that was open to the first one
    const by = change.start.wall - seen.start.wall;
    if (before === 'other' && change.repeat === 'keep' && (Math.floor(change.start.wall / DAY) !== Math.floor(seen.start.wall / DAY) || change.start.day !== old.start.day)) {
      throw new NotPossible('This repeats by a rule that only the other app knows. Change the day there, or only for this date.');
    }
    const start: Time = { ...change.start, wall: (change.start.day ? Math.floor(old.start.wall / DAY) * DAY : old.start.wall) + (change.start.day && !old.start.day ? Math.round(by / DAY) * DAY : by) };
    const dates = item.exceptions.map((p) => ({ p, id: readTime(line(p, 'RECURRENCE-ID'), item.zoneOf)! }));
    const shift = (t: Time): Time => ({ ...start, wall: start.day ? Math.floor((t.wall + by) / DAY) * DAY : t.zone.name === old.start.zone.name ? t.wall + by : start.wall + (momentFor(t, viewer) - momentFor(old.start, viewer)) });
    const gone = timesIn(item, master, 'EXDATE').map(shift);
    setSpan(master, start, { ...change.end, wall: start.wall + (change.end.wall - change.start.wall) });
    set(master, 'EXDATE', null);
    const first = master.content.findIndex(isPart);
    master.content.splice(first < 0 ? master.content.length : first, 0, ...gone.map((t) => timeLine('EXDATE', t)));
    for (const { p, id } of dates) set(p, 'RECURRENCE-ID', timeLine('RECURRENCE-ID', shift(id)));
    askAgain(master);
  }
  const now = spanOf(item, master)!;
  if (change.repeat !== 'keep' && JSON.stringify(change.repeat) !== JSON.stringify(before)) {
    for (const name of ['RRULE', 'RDATE', 'EXRULE']) set(master, name, null);
    if (change.repeat) set(master, 'RRULE', ruleLine(change.repeat, now.start));
    else set(master, 'EXDATE', null);
  } else if (moved && before && before !== 'other' && before.until) set(master, 'RRULE', ruleLine(before, now.start)); // Its end has the old time
  // A date that is no longer one of them would appear beside the others
  const lost = item.exceptions.filter((p) => {
    const id = readTime(line(p, 'RECURRENCE-ID'), item.zoneOf)!;
    return !occurrences({ ...item, exceptions: [] }, momentFor(id, viewer), momentFor(id, viewer) + 1, viewer, { steps: 50_000 }).some((o) => o.original && momentFor(o.original, viewer) === momentFor(id, viewer));
  });
  item.exceptions = item.exceptions.filter((p) => !lost.includes(p));
  item.root.content = item.root.content.filter((c) => !isPart(c) || !lost.includes(c));
  newer(master);
  touched(master);
}
const structuredCopy = (p: Part): Part => ({ name: p.name, content: p.content.map((c) => (isPart(c) ? structuredCopy(c) : c)) });

/** True: nothing is left, and the whole entry can go. */
export function removeOccurrence(item: Item, at: Occurrence, viewer: string): boolean {
  if (at.part !== item.master) {
    item.root.content = item.root.content.filter((c) => c !== at.part);
    item.exceptions = item.exceptions.filter((p) => p !== at.part);
  }
  if (!item.master) return !item.exceptions.length;
  const first = item.master.content.findIndex(isPart);
  item.master.content.splice(first < 0 ? item.master.content.length : first, 0, timeLine('EXDATE', at.original!));
  newer(item.master);
  touched(item.master);
  const bounds = boundsOf(item);
  return bounds?.end != null && !occurrences(item, bounds.start, bounds.end + DAY, viewer, { steps: 50_000 }).length;
}

/** For a mail to guests: METHOD says what they should do with it. Reminders are nobody else's business. */
export function invitation(item: Item, method: 'REQUEST' | 'CANCEL'): string {
  const copy = readItem(finish(item));
  for (const p of [copy.master, ...copy.exceptions]) {
    if (!p) continue;
    p.content = p.content.filter((c) => !isPart(c) || c.name !== 'VALARM');
    if (method === 'CANCEL') {
      set(p, 'STATUS', make('STATUS', 'CANCELLED'));
      newer(p);
    }
  }
  set(copy.root, 'METHOD', make('METHOD', method));
  return write(copy.root);
}

// ── Tasks ──

export interface TaskChange {
  title?: string;
  notes?: string;
  /** Null: none. */
  due?: Time | null;
  done?: boolean;
  priority?: 'high' | 'normal' | 'low';
}
export const priorityOf = (part: Part): 'high' | 'normal' | 'low' => {
  const n = Number(line(part, 'PRIORITY')?.value ?? 0);
  return n >= 1 && n <= 4 ? 'high' : n >= 6 && n <= 9 ? 'low' : 'normal';
};
export const isDone = (part: Part) => ['COMPLETED', 'CANCELLED'].includes(line(part, 'STATUS')?.value.trim().toUpperCase() ?? '') || (!line(part, 'STATUS') && Boolean(line(part, 'COMPLETED')));

export function changeTask(item: Item, change: TaskChange): void {
  const part = item.master ?? item.exceptions[0]!;
  if (change.title !== undefined) setText(part, 'SUMMARY', change.title);
  if (change.notes !== undefined) setText(part, 'DESCRIPTION', change.notes);
  if (change.priority !== undefined && change.priority !== priorityOf(part)) set(part, 'PRIORITY', change.priority === 'normal' ? null : make('PRIORITY', change.priority === 'high' ? '1' : '9'));
  if (change.due !== undefined) {
    const [start, due] = [readTime(line(part, 'DTSTART'), item.zoneOf), dueOf(item, part)];
    set(part, 'DURATION', null);
    set(part, 'DUE', change.due && timeLine('DUE', change.due));
    // As far before it as it was. Both have to be of one kind.
    if (!change.due) {
      if (!line(part, 'RRULE')) set(part, 'DTSTART', null);
    } else if (start) {
      const begin = { ...change.due, wall: change.due.wall - (due && due.day === start.day && due.day === change.due.day ? Math.max(0, due.wall - start.wall) : 0) };
      set(part, 'DTSTART', timeLine('DTSTART', begin));
    }
  }
  if (change.done !== undefined && change.done !== isDone(part)) {
    const next = change.done ? nextDate(item, part) : null;
    if (next) {
      // The next one is due. So the task stays, as other programs do it too.
      changeTask(item, { due: next });
    } else {
      set(part, 'STATUS', make('STATUS', change.done ? 'COMPLETED' : 'NEEDS-ACTION'));
      set(part, 'COMPLETED', change.done ? make('COMPLETED', stamp()) : null);
      set(part, 'PERCENT-COMPLETE', change.done ? make('PERCENT-COMPLETE', '100') : null);
    }
  }
  newer(part);
  touched(part);
}
export function dueOf(item: Item, part: Part): Time | null {
  return line(part, 'DUE') || (line(part, 'DTSTART') && line(part, 'DURATION')) ? (spanOf(item, part)?.end ?? null) : null;
}
function nextDate(item: Item, part: Part): Time | null {
  const [rule, due, span] = [ruleOf(part), dueOf(item, part), spanOf(item, part)];
  if (!rule || !span) return null;
  const start = span.start;
  let until = untilOf(rule, start);
  if (rule.count !== null) {
    // A number would begin anew with every date. Its last day says the same and stays true.
    const all = expand(start.wall, rule, -Infinity, Infinity, { steps: 20_000 });
    if (all.cut) return null;
    until = all.times.at(-1)!;
    const text = line(part, 'RRULE')!.value.split(';').filter((p) => !/^(COUNT|UNTIL)=/i.test(p)).join(';');
    const last = { ...start, wall: until };
    set(part, 'RRULE', make('RRULE', `${text};UNTIL=${start.day ? writeWall(until, true) : start.zone.name === null ? writeWall(until) : `${writeWall(last.zone.toMoment(until))}Z`}`));
  }
  const next = expand(start.wall, { ...rule, count: null }, start.wall + 1, start.wall + 20_000 * DAY, { steps: 20_000 }, until).times[0];
  return next === undefined ? null : { ...(due ?? start), wall: next + (due ? due.wall - start.wall : 0) };
}

export const atZone = (wall: Wall, zone: string | null, day: boolean): Time => ({ wall, day, zone: day || zone === null ? { name: null, toMoment: (w) => w } : zone === 'UTC' ? UTC : named(zone) });
export { escape, MINUTE, momentFor, textOf };

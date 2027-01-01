import { line, lines, make, param, type Part, parts } from './lines';
import { expand, readRule } from './rules';

/**
 * A time on the clock, without a zone, is kept as the milliseconds that UTC would have with the same signs. So one can
 * count with it. Only here it becomes a moment.
 */
export type Wall = number;
export const MINUTE = 60_000;
export const DAY = 86_400_000;

const formats = new Map<string, Intl.DateTimeFormat | null>();
function formatOf(zone: string): Intl.DateTimeFormat | null {
  let f = formats.get(zone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', era: 'short' });
    } catch {
      f = null;
    }
    // Names come from outside
    if (formats.size > 1000) formats.clear();
    formats.set(zone, f);
  }
  return f;
}
export const isZone = (name: string) => /^[A-Za-z][A-Za-z0-9_+\-/]{0,60}$/.test(name) && formatOf(name) !== null;

export function toWall(moment: number, zone: string): Wall {
  const p: Record<string, string> = {};
  for (const { type, value } of formatOf(zone)!.formatToParts(moment)) p[type] = value;
  const year = p['era'] === 'BC' ? 1 - Number(p['year']) : Number(p['year']);
  const at = new Date(Date.UTC(2000, Number(p['month']) - 1, Number(p['day']), Number(p['hour']), Number(p['minute']), Number(p['second'])));
  at.setUTCFullYear(year, Number(p['month']) - 1, Number(p['day']));
  return at.getTime() + (((moment % 1000) + 1000) % 1000);
}

/** Of two moments with the same time the first. A time that the clock skips is as far after the jump as it was after its begin. */
export function toMoment(wall: Wall, zone: string): number {
  const offset = (m: number) => toWall(m, zone) - m;
  const [before, after] = [offset(wall - DAY), offset(wall + DAY)];
  if (before === after) return wall - before;
  const first = wall - before;
  if (offset(first) === before) return first;
  const second = wall - after;
  return offset(second) === after ? second : first;
}

export interface Zone {
  /** Null: the time is meant wherever one is. */
  name: string | null;
  toMoment(wall: Wall): number;
}

export const named = (name: string): Zone => ({ name, toMoment: (w) => toMoment(w, name) });
export const UTC: Zone = { name: 'UTC', toMoment: (w) => w };

/** `+0530` as milliseconds. */
function offsetOf(value: string | undefined): number | null {
  const m = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(value ?? '');
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4] ?? 0)) * 1000 : null;
}

/** For names that only the program knows that wrote them: the rules stand in the same text. */
function described(name: string, part: Part): Zone | null {
  const sets = [...parts(part, 'STANDARD'), ...parts(part, 'DAYLIGHT')].flatMap((p) => {
    const [start, to, from] = [readWall(line(p, 'DTSTART')?.value), offsetOf(line(p, 'TZOFFSETTO')?.value), offsetOf(line(p, 'TZOFFSETFROM')?.value)];
    if (start === null || to === null) return [];
    const dates = lines(p, 'RDATE').flatMap((l) => l.value.split(',')).map(readWall).filter((w) => w !== null);
    return [{ start, to, from: from ?? to, dates, rule: readRule(line(p, 'RRULE')?.value) }];
  });
  if (!sets.length) return null;
  const known = new Map<number, number>();
  const offsetAt = (wall: Wall): number => {
    const year = new Date(wall).getUTCFullYear();
    let [best, offset] = [-Infinity, [...sets].sort((a, b) => a.start - b.start)[0]!.from];
    for (const s of sets) {
      const begins = [s.start, ...s.dates, ...(s.rule ? expand(s.start, s.rule, Date.UTC(year - 1, 0, 1), wall, { steps: 2000 }).times : [])];
      for (const b of begins) if (b <= wall && b > best) [best, offset] = [b, s.to];
    }
    return offset;
  };
  return {
    name,
    toMoment: (wall) => {
      // The same few times are asked again and again
      let offset = known.get(wall);
      if (offset === undefined) known.set(wall, (offset = offsetAt(wall)));
      return wall - offset;
    }
  };
}

/** The zones of one calendar text. */
export function zonesOf(calendar: Part): (id: string | undefined) => Zone {
  const found = new Map<string, Zone>();
  return (id) => {
    if (!id) return { name: null, toMoment: (w) => w };
    let zone = found.get(id);
    if (!zone) {
      const part = parts(calendar, 'VTIMEZONE').find((p) => line(p, 'TZID')?.value === id);
      // `/mozilla.org/20050126_1/Europe/Berlin`
      const end = /(?:^|\/)([A-Za-z]+\/[A-Za-z_+\-/]+|UTC)$/.exec(id)?.[1];
      const name = [id, part && line(part, 'X-LIC-LOCATION')?.value, end].find((n) => n && isZone(n));
      zone = name ? named(name) : ((part && described(id, part)) ?? UTC);
      found.set(id, zone);
    }
    return zone;
  };
}

/** `20261223T113000`, `20261223T060000Z` or `20261223`. */
export function readWall(value: string | undefined): Wall | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/.exec(value?.trim() ?? '');
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map((n) => Number(n ?? 0)) as [number, number, number, number, number, number];
  const at = new Date(0);
  at.setUTCFullYear(y, mo - 1, d);
  // A 31st of June, and a leap second
  if (at.getUTCMonth() !== mo - 1 || h > 23 || mi > 59 || s > 60) return null;
  return at.getTime() + ((h * 60 + mi) * 60 + Math.min(s, 59)) * 1000;
}
export const writeWall = (wall: Wall, day = false) => {
  const text = new Date(wall).toISOString().replace(/[-:]/g, '').slice(0, 15);
  return day ? text.slice(0, 8) : text;
};

export interface Time {
  wall: Wall;
  /** Only a date. */
  day: boolean;
  zone: Zone;
}
export function readTime(l: { value: string; params: Map<string, string[]> } | undefined, zoneOf: (id: string | undefined) => Zone): Time | null {
  const wall = readWall(l?.value);
  if (!l || wall === null) return null;
  const day = !l.value.includes('T');
  return { wall, day, zone: day ? zoneOf(undefined) : l.value.trim().endsWith('Z') ? UTC : zoneOf(l.params.get('TZID')?.[0]) };
}
export const sameTime = (a: Time, b: Time) => (a.day || b.day ? a.wall === b.wall : a.zone.toMoment(a.wall) === b.zone.toMoment(b.wall));

/** `P1DT2H`, also with a minus. */
export function readDuration(value: string | undefined): number | null {
  const m = /^([+-])?P(?:(\d{1,6})W)?(?:(\d{1,6})D)?(?:T(?:(\d{1,7})H)?(?:(\d{1,7})M)?(?:(\d{1,9})S)?)?$/.exec(value?.trim() ?? '');
  if (!m) return null;
  const [w, d, h, mi, s] = m.slice(2).map((n) => Number(n ?? 0)) as [number, number, number, number, number];
  return (m[1] === '-' ? -1 : 1) * ((((w * 7 + d) * 24 + h) * 60 + mi) * 60 + s) * 1000;
}

const sign = (ms: number) => {
  const m = Math.round(Math.abs(ms) / MINUTE);
  return `${ms < 0 ? '-' : '+'}${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`;
};
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** The rules of a zone as other programs want to have them beside an event. They follow the year of the event. */
export function describe(name: string, year: number): Part {
  const offset = (m: number) => toWall(m, name) - m;
  const changes: Array<{ at: number; from: number; to: number }> = [];
  for (let m = Date.UTC(year, 0, 1); m < Date.UTC(year + 1, 0, 1); m += DAY) {
    const [from, to] = [offset(m), offset(m + DAY)];
    if (from === to) continue;
    let [low, high] = [m, m + DAY];
    while (high - low > 1000) {
      const mid = Math.floor((low + high) / 2000) * 1000;
      if (offset(mid) === from) low = mid;
      else high = mid;
    }
    changes.push({ at: high, from, to });
  }
  const zone: Part = { name: 'VTIMEZONE', content: [make('TZID', name)] };
  const add = (kind: string, start: Wall, from: number, to: number, rule?: string) =>
    zone.content.push({ name: kind, content: [make('DTSTART', writeWall(start)), make('TZOFFSETFROM', sign(from)), make('TZOFFSETTO', sign(to)), ...(rule ? [make('RRULE', rule)] : [])] });
  // Ramadan and changes of the law follow no rule of the year: then the state at its begin has to do
  if (changes.length !== 2) {
    const now = offset(Date.UTC(year, 0, 1));
    add('STANDARD', Date.UTC(1970, 0, 1), now, now);
    return zone;
  }
  for (const { at, from, to } of changes) {
    const wall = new Date(at + from);
    const last = new Date(Date.UTC(year, wall.getUTCMonth() + 1, 0)).getUTCDate();
    const nth = wall.getUTCDate() + 7 > last ? -1 : Math.ceil(wall.getUTCDate() / 7);
    const rule = `FREQ=YEARLY;BYMONTH=${wall.getUTCMonth() + 1};BYDAY=${nth}${DAYS[wall.getUTCDay()]}`;
    const clock = (at + from) % DAY;
    const start = expand(Date.UTC(1970, 0, 1) + clock, readRule(rule)!, 0, Date.UTC(1971, 0, 1), { steps: 100, startCounts: false }).times[0]!;
    add(to > from ? 'DAYLIGHT' : 'STANDARD', start, from, to, rule);
  }
  return zone;
}
export const zoneNameOf = (l: Parameters<typeof param>[0]) => param(l, 'TZID');

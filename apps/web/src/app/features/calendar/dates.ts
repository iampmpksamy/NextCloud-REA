import type { EventEntry } from '@dainas/shared-types';
import { formatDate, formatTime } from '../../core/format';

// Everything is shown in the time zone of the browser, and a date of it is a key such as 2027-01-04.

/** Browsers still give these places the names that they had long ago. */
const NEW_NAMES: Record<string, string> = {
  'Asia/Calcutta': 'Asia/Kolkata', 'Asia/Katmandu': 'Asia/Kathmandu', 'Asia/Rangoon': 'Asia/Yangon', 'Asia/Saigon': 'Asia/Ho_Chi_Minh', 'Europe/Kiev': 'Europe/Kyiv', 'America/Buenos_Aires': 'America/Argentina/Buenos_Aires', 'Atlantic/Faeroe': 'Atlantic/Faroe', 'America/Godthab': 'America/Nuuk'
};
export function newName(zone: string): string {
  const name = NEW_NAMES[zone] ?? zone;
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return name;
  } catch {
    return zone;
  }
}
export const ZONE = newName(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
const two = (n: number) => String(n).padStart(2, '0');
export const keyOf = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
export const dateOf = (key: string): Date => new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)));
export const isKey = (key: string | undefined): key is string => /^(19|20|21)\d{2}-\d{2}-\d{2}$/.test(key ?? '') && keyOf(dateOf(key!)) === key;
export function plusDays(key: string, days: number): string {
  const d = dateOf(key);
  return keyOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() + days));
}
export function plusMonths(key: string, months: number): string {
  const d = dateOf(key);
  const last = new Date(d.getFullYear(), d.getMonth() + months + 1, 0).getDate();
  return keyOf(new Date(d.getFullYear(), d.getMonth() + months, Math.min(d.getDate(), last)));
}
/** The Monday of its week. */
export const monday = (key: string): string => plusDays(key, -((dateOf(key).getDay() + 6) % 7));
export const firstOfMonth = (key: string): string => `${key.slice(0, 8)}01`;

/** As it stands in a field for date and time. */
export const clockOf = (d: Date): string => `${keyOf(d)}T${two(d.getHours())}:${two(d.getMinutes())}`;
/** A time of the clock, later by so many minutes. Time zones do not matter here. */
export const plusMinutes = (clock: string, minutes: number): string => new Date(Date.parse(`${clock}:00Z`) + minutes * 60_000).toISOString().slice(0, 16);
export const minutesBetween = (from: string, to: string): number => (Date.parse(`${to}:00Z`) - Date.parse(`${from}:00Z`)) / 60_000;

/** "Kolkata (GMT+5:30)" */
export function zoneLabel(zone: string, at = new Date()): string {
  let offset: string;
  try {
    offset = new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? '';
  } catch {
    return zone;
  }
  const city = zone.split('/').pop()!.replace(/_/g, ' ');
  return offset && offset !== city ? `${city} (${offset})` : city;
}

export interface Placed {
  event: EventEntry;
  /** Minutes of the day. */
  from: number;
  to: number;
  column: number;
  columns: number;
}
/** Is it shown above the hours? */
export const isLong = (e: EventEntry): boolean => e.allDay || Date.parse(e.end) - Date.parse(e.start) >= 86_400_000;

export function touches(e: EventEntry, key: string): boolean {
  if (e.allDay) return e.start <= key && e.end >= key;
  const [from, to] = [dateOf(key).getTime(), dateOf(plusDays(key, 1)).getTime()];
  const [start, end] = [Date.parse(e.start), Date.parse(e.end)];
  return start < to && (end > from || (start === end && start >= from));
}

/** Puts the events of one day beside each other where they are at the same time. */
export function place(events: EventEntry[], key: string): Placed[] {
  const SHORTEST = 30; // Otherwise nobody could read or hit it
  const all = events
    .filter((e) => !isLong(e) && touches(e, key))
    .map((event) => {
      const [s, e] = [new Date(event.start), new Date(event.end)];
      const from = Math.min(keyOf(s) < key ? 0 : s.getHours() * 60 + s.getMinutes(), 1440 - SHORTEST);
      return { event, from, to: Math.max(keyOf(e) > key ? 1440 : e.getHours() * 60 + e.getMinutes(), from + SHORTEST), column: 0, columns: 1 };
    })
    .sort((a, b) => a.from - b.from || b.to - a.to);
  let group: Placed[] = [];
  let end = 0;
  const finish = () => {
    const columns = Math.max(0, ...group.map((p) => p.column)) + 1;
    for (const p of group) p.columns = columns;
    group = [];
  };
  for (const p of all) {
    if (group.length && p.from >= end) finish();
    if (!group.length) end = 0;
    const busy = new Set(group.filter((o) => o.to > p.from).map((o) => o.column));
    while (busy.has(p.column)) p.column += 1;
    group.push(p);
    end = Math.max(end, p.to);
  }
  finish();
  return all;
}

const short = (key: string) => formatDate(dateOf(key), { day: 'numeric', month: 'short' });
/** What is read beside the title. The day is known to whoever reads it. */
export function timeText(e: EventEntry): string {
  if (e.allDay) return e.start === e.end ? 'All day' : `${short(e.start)} to ${short(e.end)}`;
  const [s, t] = [new Date(e.start), new Date(e.end)];
  const until = keyOf(s) === keyOf(t) ? formatTime(t) : `${short(keyOf(t))}, ${formatTime(t)}`;
  return `${keyOf(s) === keyOf(t) ? '' : `${short(keyOf(s))}, `}${formatTime(s)}${s.getTime() === t.getTime() ? '' : `–${until}`}`;
}

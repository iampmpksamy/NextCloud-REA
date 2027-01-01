import { formatDate } from './format';

const keyOf = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** "Today", "Yesterday", "16 December", and with the year if it is another one. */
export function dayName(d: Date, now = new Date()): string {
  if (keyOf(d) === keyOf(now)) return 'Today';
  if (keyOf(d) === keyOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return 'Yesterday';
  return formatDate(d, { day: 'numeric', month: 'long', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}
/** In the order in which they come, one group for each day. */
export function byDay<T extends { at: string }>(all: readonly T[]): Array<{ key: string; label: string; items: T[] }> {
  const days: Array<{ key: string; label: string; items: T[] }> = [];
  for (const x of all) {
    const d = new Date(x.at);
    const key = keyOf(d);
    if (days.at(-1)?.key !== key) days.push({ key, label: dayName(d), items: [] });
    days.at(-1)!.items.push(x);
  }
  return days;
}

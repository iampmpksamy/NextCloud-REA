import type { Folder } from './bridge';

export function size(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let n = bytes / 1000;
  let u = 0;
  while (n >= 999.5 && u < units.length - 1) {
    n /= 1000;
    u += 1;
  }
  return `${n < 10 ? n.toFixed(1).replace(/\.0$/, '') : Math.round(n)} ${units[u]}`;
}

export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export function when(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86_400_000);
  if (days === 0) return `Today ${clock(iso)}`;
  if (days === 1) return `Yesterday ${clock(iso)}`;
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

export const host = (address: string): string => address.replace(/^https?:\/\//, '');

export const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => [...w][0]!.toUpperCase())
    .filter((_, i, all) => i === 0 || i === all.length - 1)
    .join('');

/** The state of a folder in a few words. */
export function summary(f: Folder): string {
  const needs = f.problems.length;
  switch (f.state) {
    case 'new':
      return 'Not started yet';
    case 'signedOut':
      return 'Signed out';
    case 'stopped':
      return 'Stopped';
    case 'offline':
      return 'Waiting for the server. Your changes are sent later';
    case 'paused':
      return f.pausedUntil ? `Paused until ${clock(f.pausedUntil)}` : 'Paused';
    case 'working':
      if (f.passing) return `${f.passing.sending ? 'Uploading' : 'Downloading'}, ${size(f.passing.total - f.passing.done)} left`;
      return 'Syncing';
    case 'attention':
      return needs === 1 ? '1 item needs you' : `${needs} items need you`;
    case 'inStep':
      if (f.later) return `${f.later === 1 ? '1 large file waits' : `${f.later} large files wait`} for Wi-Fi or cable`;
      return f.lastChange ? `Up to date. Last change ${clock(f.lastChange)}` : 'Up to date';
  }
}

const DONE: Record<string, string> = {
  'file sent': 'Uploaded',
  'new folder sent': 'New folder uploaded',
  'was sent before': 'Uploaded',
  fetched: 'Downloaded',
  listed: 'Comes when you open it',
  'new folder from the server': 'New folder from the server',
  'gone on the server': 'Moved to the trash of this computer',
  'left out': 'Stays on the server only',
  'moved here': 'Moved as on the server',
  'found its place': 'Moved as on the server',
  'spelled as on the server': 'Renamed as on the server',
  'move sent': 'Move or new name sent',
  'given way': 'Exchanging names',
  'fetched again': 'Fetched again',
  'deletion sent': 'Moved to the trash of the server'
};
export const did = (what: string): string => DONE[what] ?? 'Changed';

export const message = (e: unknown): string => (typeof e === 'string' ? e : e instanceof Error ? e.message : 'That did not work. Try again.');

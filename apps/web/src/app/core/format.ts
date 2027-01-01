import type { Region } from '@dainas/shared-types';

let region: string | undefined;
/** How dates and times look. "system" follows the browser. */
export function setRegion(value: Region): void {
  region = value === 'system' ? undefined : value;
}
export function formatTime(d: Date, seconds = false): string {
  return d.toLocaleTimeString(region, { hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) });
}
export function formatDate(d: Date, options: Intl.DateTimeFormatOptions): string {
  return d.toLocaleDateString(region, options);
}
export function formatFull(iso: string): string {
  return new Date(iso).toLocaleString(region, { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1000;
  let i = 0;
  while (value >= 999.5 && i < units.length - 1) {
    value /= 1000;
    i += 1;
  }
  return `${value < 10 ? value.toFixed(1) : value.toFixed(0)} ${units[i]}`;
}

export function formatWhen(iso: string): string {
  const d = new Date(iso);
  return new Date().toDateString() === d.toDateString()
    ? `Today ${formatTime(d)}`
    : d.toLocaleDateString(region, { day: 'numeric', month: 'short', year: 'numeric' });
}

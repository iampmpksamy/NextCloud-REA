import type { TalkMessage } from '@dainas/shared-types';
import { formatDate, formatTime } from '../../core/format';

export const initials = (name: string): string => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]!.toUpperCase()).join('') || '?';

const GONE = 'Somebody whose account was removed';

/** What happened, for everything that is no message. */
export function happened(m: TalkMessage, me: string): string {
  const who = m.from?.id === me ? 'You' : (m.from?.name ?? GONE);
  const whom = m.about?.id === me ? 'you' : (m.about?.name ?? 'somebody');
  if (m.kind === 'made') return `${who} made the group “${m.text}”`;
  if (m.kind === 'named') return `${who} named the group “${m.text}”`;
  if (m.kind === 'added') return `${who} added ${whom}`;
  if (m.kind === 'removed') return `${who} removed ${whom}`;
  if (m.kind === 'cancelled') return `${who} cancelled the meeting “${m.text}”, ${timesOf(m.meeting!)}`;
  if (m.kind === 'missed') return m.from?.id === me ? 'Nobody answered your call' : `Missed call from ${who}`;
  if (m.kind === 'call') return `Call, ${took(Number(m.text))}`;
  return `${who} left the group`;
}
const took = (seconds: number): string => {
  const minutes = Math.round(seconds / 60);
  return minutes < 1 ? 'less than a minute' : minutes === 1 ? '1 minute' : minutes < 60 ? `${minutes} minutes` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};

/** One line for the list. */
export function inWords(m: TalkMessage, me: string, group: boolean): string {
  if (m.kind !== 'text' && m.kind !== 'meeting') return happened(m, me);
  const what = m.kind === 'meeting' ? (m.deleted ? 'Meeting cancelled' : `Meeting: ${m.text}`) : m.deleted ? 'Message deleted' : m.text || `File: ${m.file?.name ?? ''}`;
  const who = m.from?.id === me ? 'You: ' : group && m.from ? `${m.from.name}: ` : '';
  return who + what;
}

/** Addresses in a text, so that they can be opened. Everything else stays text. */
export function parts(text: string): Array<{ text: string; link: boolean }> {
  const all: Array<{ text: string; link: boolean }> = [];
  let at = 0;
  for (const m of text.matchAll(/https?:\/\/[^\s<>"“”]+/gi)) {
    // A full stop after it ends the sentence, and a bracket closes one that was opened before
    let address = m[0].replace(/[.,;:!?'’]+$/, '');
    if (address.endsWith(')') && !address.includes('(')) address = address.slice(0, -1);
    if (!URL.canParse(address)) continue;
    if (m.index > at) all.push({ text: text.slice(at, m.index), link: false });
    all.push({ text: address, link: true });
    at = m.index + address.length;
  }
  if (at < text.length) all.push({ text: text.slice(at), link: false });
  return all;
}

/** "Mon, 4 Jan, 10:00 to 10:45", in the time of this browser. */
export function timesOf({ start, end }: { start: string; end: string }): string {
  const [from, to] = [new Date(start), new Date(end)];
  const day = (d: Date) => formatDate(d, { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
  return `${day(from)}, ${formatTime(from)} to ${from.toDateString() === to.toDateString() ? '' : `${day(to)}, `}${formatTime(to)}`;
}

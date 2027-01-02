import { newId } from '@dainas/cloud-sdk';
import type { MailFolder, MailLetter, MailMessage, MailParty, MailPlace, MailRole } from '@dainas/shared-types';
import { formatDate, formatFull, formatTime } from '../../core/format';

export type Kind = 'reply' | 'all' | 'forward';

export const emptyLetter = (): MailLetter => ({ id: newId(), to: '', cc: '', bcc: '', subject: '', text: '', attachments: [], inReplyTo: null, references: [], answers: null, replaces: null });

/** As it can be typed into the field for recipients. */
export function typed(p: MailParty): string {
  const name = p.name.replaceAll('"', '');
  if (!name || name === p.address) return p.address;
  return /[,;<>]/.test(name) ? `"${name}" <${p.address}>` : `${name} <${p.address}>`;
}
export const nameOf = (p: MailParty | null | undefined): string => p?.name || p?.address || 'Unknown sender';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const quoted = (text: string) => text.trimEnd().split('\n').map((l) => (l.startsWith('>') ? `>${l}` : `> ${l}`)).join('\n');

/** `own`: the address of the mailbox, which gets no answer of its own. */
export function answer(m: MailMessage, place: MailPlace, kind: Kind, own: string): MailLetter {
  const from = m.from ? nameOf(m.from) : 'Somebody';
  const conversation = { inReplyTo: m.messageId, references: [...m.references, ...(m.messageId ? [m.messageId] : [])].slice(-50) };
  if (kind === 'forward') {
    const head = [`From: ${m.from ? typed(m.from) : ''}`, `Date: ${formatFull(m.date)}`, `Subject: ${m.subject}`, `To: ${m.to.map(typed).join(', ')}`];
    return {
      ...emptyLetter(),
      ...conversation,
      subject: /^(fwd?|wg):/i.test(m.subject) ? m.subject : `Fwd: ${m.subject}`,
      text: `\n\n---------- Forwarded message ----------\n${head.join('\n')}\n\n${m.text}`,
      // Pictures inside the text too, which becomes plain
      attachments: [...m.attachments, ...m.pictures].map((a) => ({ mail: place, part: a.part, name: a.name, size: a.size }))
    };
  }
  // An answer to what I wrote myself goes to the same people once more
  const mine = m.from !== null && same(m.from.address, own);
  const to = mine ? m.to : m.replyTo.length ? m.replyTo : m.from ? [m.from] : [];
  const others = kind === 'all' ? [...(mine ? [] : m.to), ...m.cc].filter((p, i, all) => !same(p.address, own) && !to.some((t) => same(t.address, p.address)) && all.findIndex((x) => same(x.address, p.address)) === i) : [];
  return {
    ...emptyLetter(),
    ...conversation,
    to: to.map(typed).join(', '),
    cc: others.map(typed).join(', '),
    subject: /^(re|aw):/i.test(m.subject) ? m.subject : `Re: ${m.subject}`,
    text: `\n\nOn ${formatFull(m.date)}, ${from} wrote:\n${quoted(m.text)}`,
    answers: place
  };
}

/** Whether there is anybody else whom "Reply" would leave out. */
export const hasOthers = (m: MailMessage, own: string): boolean => answer(m, { folder: '', validity: 0, uid: 0 }, 'all', own).cc !== '';

const ROLES: Record<MailRole, string> = { inbox: 'Inbox', sent: 'Sent', drafts: 'Drafts', archive: 'Archive', junk: 'Junk', trash: 'Trash' };
/** Folders have other names with every provider, and in every language. */
export const folderName = (f: MailFolder): string => (f.role ? ROLES[f.role] : f.name);

export function shortWhen(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (d.toDateString() === now.toDateString()) return formatTime(d);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return formatDate(d, { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

/** In the address of the page */
export const placeText = (p: MailPlace): string => `${p.validity}.${p.uid}`;
export function placeFrom(folder: string, text: string): MailPlace | null {
  const found = /^(\d{1,10})\.(\d{1,10})$/.exec(text);
  return found ? { folder, validity: Number(found[1]), uid: Number(found[2]) } : null;
}

/** A draft in the address of the page, which then opens again after loading the page anew */
export const draftText = (box: string, p: MailPlace): string => `${box}~${placeText(p)}~${p.folder}`;
export function draftFrom(text: string | undefined): { box: string; place: MailPlace } | null {
  const [, box, at, folder] = /^([0-9a-f-]{36})~([\d.]+)~(.+)$/s.exec(text ?? '') ?? [];
  const place = box ? placeFrom(folder!, at!) : null;
  return place && { box: box!, place };
}

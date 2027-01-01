import crypto from 'node:crypto';
import { BadText, escape, type Line, line, lines, make, type Part, read, set, split, textOf, unescape, write } from './lines';

/** What lists need of a contact, so that not every card has to be read for them. */
export interface CardBrief {
  name: string;
  company: string;
  emails: string[];
  phones: string[];
  /** A group of contacts, as Apple keeps them. */
  group?: boolean;
}
export interface Card {
  root: Part;
  uid: string;
  brief: CardBrief;
}

export function readCard(text: string): Card {
  const root = read(text);
  if (root.name !== 'VCARD') throw new BadText('This is no contact.');
  const uid = line(root, 'UID')?.value.trim();
  if (!uid || uid.length > 1000) throw new BadText('A contact needs a UID.');
  return { root, uid, brief: briefOf(root) };
}

const short = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 300);
const plainValue = (l: Line) => unescape(l.value).trim().replace(/^(mailto|tel):/i, '');
function briefOf(root: Part): CardBrief {
  const name = line(root, 'N') ? split(line(root, 'N')!.value, ';') : [];
  const company = short(split(line(root, 'ORG')?.value ?? '', ';')[0]!);
  const emails = lines(root, 'EMAIL').map(plainValue).filter(Boolean).slice(0, 20).map(short);
  const phones = lines(root, 'TEL').map(plainValue).filter(Boolean).slice(0, 20).map(short);
  const shown = short(textOf(root, 'FN')) || short([name[1], name[2], name[0]].filter(Boolean).join(' ')) || company || emails[0] || phones[0] || 'No name';
  const group = [line(root, 'KIND'), line(root, 'X-ADDRESSBOOKSERVER-KIND')].some((l) => l?.value.trim().toLowerCase() === 'group');
  return { name: shown, company, emails, phones, ...(group ? { group } : {}) };
}

export function newCard(): Card {
  const uid = crypto.randomUUID();
  const root: Part = { name: 'VCARD', content: [make('VERSION', '3.0'), make('PRODID', '-//6DAiNAS//Cloud//EN'), make('UID', uid)] };
  return { root, uid, brief: briefOf(root) };
}
export { escape, line, lines, make, set, split, write };

import crypto from 'node:crypto';
import type { ContactAddress, ContactDetails, ContactWay, CreateContactSchema, WayKind } from '@dainas/shared-types';
import type { z } from 'zod';
import { BadText, escape, isPart, type Line, line, lines, make, param, type Part, read, set, setFirst, setText, split, textOf, unescape, write } from './lines';

/** What lists need of a contact, so that not every card has to be read for them. */
export interface CardBrief {
  name: string;
  company: string;
  job: string;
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
  return { name: shown, company, job: short(textOf(root, 'TITLE')), emails, phones, ...(group ? { group } : {}) };
}

export function newCard(): Card {
  const uid = crypto.randomUUID();
  const root: Part = { name: 'VCARD', content: [make('VERSION', '3.0'), make('PRODID', '-//6DAiNAS//Cloud//EN'), make('UID', uid)] };
  return { root, uid, brief: briefOf(root) };
}

const cut = (s: string, most: number) => s.replace(/\s+/g, ' ').trim().slice(0, most).trim();
const KINDS: Record<string, WayKind> = { HOME: 'home', WORK: 'work', CELL: 'mobile' };
const TYPES: Record<WayKind, string | null> = { home: 'HOME', work: 'WORK', mobile: 'CELL', other: null };
const typesOf = (l: Line) => (l.params.get('TYPE') ?? []).flatMap((t) => t.split(',')).map((t) => t.trim().toUpperCase());
function kindOf(l: Line): WayKind {
  const types = typesOf(l);
  return KINDS[types.find((t) => t === 'CELL') ?? types.find((t) => t in KINDS) ?? ''] ?? 'other';
}
/** Apple writes names of its own beside the line, in the same group: `_$!<Home>!$_` */
function labelOf(labels: Map<string, Line[]>, l: Line): string | null {
  const own = l.group ? labels.get(l.group.toLowerCase())?.[0] : undefined;
  const text = own ? unescape(own.value).replace(/^_\$!<(.*)>!\$_$/, '$1').trim().slice(0, 100) : '';
  return text || null;
}

function labelsOf(root: Part): Map<string, Line[]> {
  const all = new Map<string, Line[]>();
  for (const l of lines(root, 'X-ABLABEL')) all.set(l.group.toLowerCase(), [...(all.get(l.group.toLowerCase()) ?? []), l]);
  return all;
}

const PICTURES: Record<string, string> = { JPEG: 'jpeg', JPG: 'jpeg', PNG: 'png', GIF: 'gif', WEBP: 'webp' };
function photoOf(root: Part): string | null {
  const l = line(root, 'PHOTO');
  if (!l) return null;
  const inside = /^data:image\/(jpeg|png|gif|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(l.value.trim());
  if (inside) return `data:image/${inside[1]!.toLowerCase()};base64,${inside[2]!}`;
  const type = typesOf(l).map((t) => PICTURES[t.replace('IMAGE/', '')]).find(Boolean) ?? 'jpeg';
  const data = l.value.replace(/\s/g, '');
  return ['B', 'BASE64'].includes(param(l, 'ENCODING')?.toUpperCase() ?? '') && /^[A-Za-z0-9+/=]+$/.test(data) ? `data:image/${type};base64,${data}` : null;
}
function birthdayOf(root: Part): string | null {
  const l = line(root, 'BDAY');
  const found = /^(\d{4}|--)-?(\d{2})-?(\d{2})(?:T.*)?$/.exec(l?.value.trim() ?? '');
  if (!found) return null;
  const noYear = found[1] === '--' || found[1] === param(l, 'X-APPLE-OMIT-YEAR');
  return `${noYear ? '-' : found[1]!}-${found[2]!}-${found[3]!}`;
}

/** What the page shows. The keys are the places of the lines in the text, so they fit this one version only. */
export function detailsOf(card: Card): Omit<ContactDetails, 'id' | 'bookId' | 'version'> {
  const { root, brief } = card;
  const labels = labelsOf(root);
  const ways = (name: string) => root.content.flatMap((l, key): ContactWay[] => (isPart(l) || l.name !== name || !plainValue(l) ? [] : [{ key, kind: kindOf(l), label: labelOf(labels, l), value: short(plainValue(l)) }]));
  const name = split(line(root, 'N')?.value ?? '', ';').map((n) => cut(n, 200));
  return {
    name: brief.name,
    // A card with one whole name only: it stands in the first field
    given: name[1] || (name[0] ? '' : cut(textOf(root, 'FN'), 200)),
    family: name[0] ?? '',
    company: brief.company,
    job: brief.job,
    emails: ways('EMAIL'),
    phones: ways('TEL'),
    addresses: root.content.flatMap((l, key): ContactAddress[] => {
      if (isPart(l) || l.name !== 'ADR') return [];
      const a = split(l.value, ';').map((x) => cut(x.replace(/\s*\n\s*/g, ', '), 100));
      return [{ key, kind: kindOf(l), label: labelOf(labels, l), street: [a[0], a[1], a[2]].filter(Boolean).join(', ').slice(0, 300), city: a[3] ?? '', region: a[4] ?? '', postcode: (a[5] ?? '').slice(0, 50), country: a[6] ?? '' }];
    }),
    birthday: birthdayOf(root),
    website: cut(unescape(line(root, 'URL')?.value ?? ''), 1000),
    notes: textOf(root, 'NOTE').slice(0, 20_000),
    photo: photoOf(root)
  };
}

/** The name as a whole after another first or last name. A title or a "Jr." stays where it was. */
function wholeName(whole: string, old: { given: string; family: string }, next: { given: string; family: string }, parts: string[]): string {
  const [a, b] = [old.given ? whole.indexOf(old.given) : -1, old.family ? whole.lastIndexOf(old.family) : -1];
  const apart = a < 0 || b < 0 || a + old.given.length <= b || b + old.family.length <= a;
  const known = (was: string, is: string, at: number) => (was ? at >= 0 : !is);
  if (!apart || !known(old.given, next.given, a) || !known(old.family, next.family, b)) return [parts[3], next.given, parts[2], next.family, parts[4]].filter(Boolean).join(' ');
  // From behind, so that the other place stays right
  const places = [{ at: a, was: old.given, is: next.given }, { at: b, was: old.family, is: next.family }].filter((p) => p.was).sort((x, y) => y.at - x.at);
  return places.reduce((text, p) => text.slice(0, p.at) + p.is + text.slice(p.at + p.was.length), whole).replace(/\s+/g, ' ').trim();
}

type Input = z.output<typeof CreateContactSchema>;
/** Only what is different from before is written. Every other line stays as it came. */
export function changeCard(card: Card, next: Input): void {
  const { root } = card;
  const old = detailsOf(card);
  const isNew = line(root, 'VERSION')?.value.trim() === '4.0';

  // The lines by their places first, before any other change moves them
  const before = [...root.content];
  const gone = new Set<Line>();
  const fresh: Line[] = [];
  const labels = labelsOf(root);
  const loseLabel = (l: Line) => l.group && labels.get(l.group.toLowerCase())?.forEach((x) => gone.add(x));
  const walk = <T extends { key: number | null; kind: WayKind }, O extends { key: number; kind: WayKind }>(name: string, given: T[], had: O[], same: (a: T, b: O) => boolean, valueOf: (a: T, l: Line | null) => string) => {
    const kept = new Set<number>();
    for (const g of given) {
      const was = had.find((h) => h.key === g.key && !kept.has(h.key));
      if (!was) {
        fresh.push(make(name, valueOf(g, null), { TYPE: TYPES[g.kind] ?? undefined }));
        continue;
      }
      kept.add(was.key);
      const l = before[was.key] as Line;
      if (same(g, was) && g.kind === was.kind) continue;
      const params: Record<string, string[]> = Object.fromEntries(l.params);
      if (g.kind !== was.kind) {
        params['TYPE'] = [...(l.params.get('TYPE') ?? []).flatMap((t) => t.split(',')).filter((t) => !(t.trim().toUpperCase() in KINDS)), ...(TYPES[g.kind] ? [TYPES[g.kind]!] : [])];
        loseLabel(l);
      }
      const changed = make(name, same(g, was) ? l.value : valueOf(g, l), params, l.group);
      root.content[root.content.indexOf(l)] = changed;
    }
    for (const h of had.filter((x) => !kept.has(x.key))) {
      const l = before[h.key] as Line;
      gone.add(l);
      loseLabel(l);
    }
  };
  const way = (a: { value: string }, b: { value: string }) => a.value === b.value;
  walk('EMAIL', next.emails, old.emails, way, (a) => escape(a.value));
  walk('TEL', next.phones, old.phones, way, (a, l) => (l && /^tel:/i.test(l.value) ? `tel:${a.value.replace(/[^+\d*#,;-]/g, '')}` : escape(a.value)));
  const fields = ['street', 'city', 'region', 'postcode', 'country'] as const;
  walk('ADR', next.addresses.filter((a) => fields.some((f) => a[f])), old.addresses, (a, b) => fields.every((f) => a[f] === b[f]), (a) => ['', '', ...fields.map((f) => escape(a[f]))].join(';'));
  root.content = [...root.content.filter((c) => isPart(c) || !gone.has(c)), ...fresh];

  if (next.given !== old.given || next.family !== old.family) {
    const l = line(root, 'N');
    const name = split(l?.value ?? '', ';');
    while (name.length < 5) name.push('');
    [name[0], name[1]] = [next.family, next.given];
    set(root, 'N', make('N', name.map(escape).join(';'), l ? Object.fromEntries([...l.params].filter(([k]) => k !== 'SORT-AS')) : {}, l?.group));
    setFirst(root, 'FN', escape(wholeName(textOf(root, 'FN'), old, next, name)));
  }
  if (next.company !== old.company) {
    const org = split(line(root, 'ORG')?.value ?? '', ';');
    org[0] = next.company;
    setFirst(root, 'ORG', org.some(Boolean) ? org.map(escape).join(';') : null);
  }
  if (next.job !== old.job) setText(root, 'TITLE', next.job);
  if (next.website !== old.website) {
    const l = line(root, 'URL');
    setFirst(root, 'URL', next.website || null);
    // The name that another program gave to this address alone
    if (l?.group && !next.website) root.content = root.content.filter((c) => isPart(c) || !labels.get(l.group.toLowerCase())?.includes(c));
  }
  if (next.notes !== old.notes) setText(root, 'NOTE', next.notes);
  if (next.birthday !== old.birthday) {
    const day = next.birthday;
    const noYear = day?.startsWith('--');
    set(root, 'BDAY', !day ? null : isNew ? make('BDAY', noYear ? `--${day.slice(2).replace('-', '')}` : day.replaceAll('-', '')) : noYear ? make('BDAY', `1604-${day.slice(2)}`, { 'X-APPLE-OMIT-YEAR': '1604' }) : make('BDAY', day));
  }
  // Both are wanted in every card, and some programs refuse one without them
  if (!line(root, 'N')) set(root, 'N', make('N', `${escape(next.family)};${escape(next.given)};;;`));
  if (!textOf(root, 'FN').trim()) set(root, 'FN', make('FN', escape(briefOf(root).name)));
  if (line(root, 'REV')) set(root, 'REV', make('REV', new Date().toISOString().replace(/[-:]|\.\d+/g, '')));
  card.brief = briefOf(root);
}
export { escape, line, lines, make, set, split, write };

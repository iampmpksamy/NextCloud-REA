/**
 * The line format that iCalendar (RFC 5545) and vCard (RFC 6350) share. A text is read into a tree that keeps every line
 * as it came. Whoever changes one property leaves all others alone, also those that nobody here knows.
 */
export interface Line {
  /** In capitals. */
  name: string;
  /** What stands before a dot in vCards: `item1.EMAIL`. */
  group: string;
  params: Map<string, string[]>;
  value: string;
  /** The whole line, unfolded. */
  raw: string;
}
export interface Part {
  name: string;
  /** Lines and parts in their order. */
  content: Array<Line | Part>;
}

export class BadText extends Error {}
const MOST_LINES = 50_000;
const MOST_DEPTH = 8;

export const isPart = (c: Line | Part): c is Part => 'content' in c;
export const parts = (p: Part, name?: string): Part[] => p.content.filter(isPart).filter((c) => name === undefined || c.name === name);
export const lines = (p: Part, name?: string): Line[] => p.content.filter((c): c is Line => !isPart(c)).filter((l) => name === undefined || l.name === name);
export const line = (p: Part, name: string): Line | undefined => lines(p, name)[0];
export const param = (l: Line | undefined, name: string): string | undefined => l?.params.get(name)?.[0];

function readLine(raw: string): Line {
  // The value begins after the first colon that is in no quotes
  const head = /^(?:([A-Za-z0-9-]+)\.)?([A-Za-z0-9-]+)((?:;[A-Za-z0-9-]+(?:=(?:"[^"]*"|[^";:,]*)(?:,(?:"[^"]*"|[^";:,]*))*)?)*):/.exec(raw);
  if (!head) throw new BadText('A line cannot be read.');
  const params = new Map<string, string[]>();
  for (const [, name, values] of head[3]!.matchAll(/;([A-Za-z0-9-]+)(?:=((?:"[^"]*"|[^";:,]*)(?:,(?:"[^"]*"|[^";:,]*))*))?/g)) {
    // vCard 2.1 and old programs write `;HOME` for `;TYPE=HOME`
    const [key, list] = values === undefined ? ['TYPE', [name!]] : [name!.toUpperCase(), [...values.matchAll(/"([^"]*)"|([^",]+)/g)].map((m) => m[1] ?? m[2]!)];
    params.set(key, [...(params.get(key) ?? []), ...list]);
  }
  return { group: head[1] ?? '', name: head[2]!.toUpperCase(), params, value: raw.slice(head[0].length), raw };
}

/** One part that stands for the whole, for example VCALENDAR. */
export function read(text: string): Part {
  const all = text.replace(/^\uFEFF/, '').replace(/\r\n?|\n/g, '\n').replace(/\n[ \t]/g, '').split('\n').filter((l) => l.trim());
  if (all.length > MOST_LINES) throw new BadText('This has too many lines.');
  let root: Part | null = null;
  const open: Part[] = [];
  for (const raw of all) {
    const l = readLine(raw);
    const name = l.value.trim().toUpperCase();
    if (l.name === 'BEGIN') {
      if ((root && !open.length) || open.length >= MOST_DEPTH) throw new BadText('This is not one item.');
      const p: Part = { name, content: [] };
      if (open.length) open.at(-1)!.content.push(p);
      else root = p;
      open.push(p);
    } else if (l.name === 'END') {
      if (open.pop()?.name !== name) throw new BadText('A part has no end.');
    } else if (open.length) open.at(-1)!.content.push(l);
    else throw new BadText('A line belongs to nothing.');
  }
  if (!root || open.length) throw new BadText('A part has no end.');
  return root;
}

/** No line is longer than 75 bytes, and no sign is cut in two. */
function fold(raw: string): string {
  if (Buffer.byteLength(raw) <= 75) return raw;
  let [out, size] = ['', 0];
  for (const sign of raw) {
    const more = Buffer.byteLength(sign);
    if (size + more > 75) [out, size] = [`${out}\r\n `, 1];
    out += sign;
    size += more;
  }
  return out;
}

export function write(p: Part): string {
  return `BEGIN:${p.name}\r\n${p.content.map((c) => (isPart(c) ? write(c) : `${fold(c.raw)}\r\n`)).join('')}END:${p.name}\r\n`;
}

const safe = (v: string) => {
  // eslint-disable-next-line no-control-regex
  const plain = v.replace(/["\u0000-\u001f\u007f]/g, ' ');
  return /[;:,]/.test(plain) ? `"${plain}"` : plain;
};
/** `value` is written as it is. Text goes through `escape` first. */
export function make(name: string, value: string, params: Record<string, string | string[] | undefined> = {}, group = ''): Line {
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\u0000-\u0008\u000a-\u001f\u007f]/g, ' ');
  const given = Object.entries(params).filter((e): e is [string, string | string[]] => e[1] !== undefined && e[1].length > 0);
  return readLine(`${group ? `${group}.` : ''}${name}${given.map(([k, v]) => `;${k}=${[v].flat().map(safe).join(',')}`).join('')}:${clean}`);
}

export const escape = (text: string) => text.replace(/\r\n?/g, '\n').replace(/[\\;,]/g, '\\$&').replace(/\n/g, '\\n');
export const unescape = (value: string) => value.replace(/\\([\s\S])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
/** At signs that are not escaped. Each piece is unescaped. */
export function split(value: string, at: ',' | ';'): string[] {
  const out = [''];
  for (const [piece] of value.matchAll(/\\[\s\S]|[\s\S]/g)) {
    if (piece === at) out.push('');
    else out[out.length - 1] += piece;
  }
  return out.map(unescape);
}
export const textOf = (p: Part, name: string) => unescape(line(p, name)?.value ?? '');

/** Puts one line in the place of all with this name, or takes them away. */
export function set(p: Part, name: string, next: Line | null): void {
  const at = p.content.findIndex((c) => !isPart(c) && c.name === name);
  p.content = p.content.filter((c, i) => i === at || isPart(c) || c.name !== name);
  if (at >= 0) p.content.splice(at, 1, ...(next ? [next] : []));
  else if (next) {
    // Before the parts inside, as the order of RFC 5545 wants it
    const first = p.content.findIndex(isPart);
    p.content.splice(first < 0 ? p.content.length : first, 0, next);
  }
}
/** Another value for the first line of this name. Its group and what it says about itself stay, and so do more lines of this name. */
export function setFirst(p: Part, name: string, value: string | null): void {
  const old = line(p, name);
  if (!old) return value === null ? undefined : set(p, name, make(name, value));
  // These would say how the old text was written, or where more of it is
  const params = Object.fromEntries([...old.params].filter(([k]) => !['ENCODING', 'CHARSET', 'ALTREP'].includes(k)));
  p.content = p.content.flatMap((c) => (c !== old ? [c] : value === null ? [] : [make(name, value, params, old.group)]));
}
export function setText(p: Part, name: string, text: string): void {
  if (textOf(p, name) !== text) setFirst(p, name, text ? escape(text) : null);
}

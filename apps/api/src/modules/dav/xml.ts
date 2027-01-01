import { HttpStatus } from '@nestjs/common';
import type { Request } from 'express';
import { SaxesParser } from 'saxes';
import { fail } from '../../common/errors';

export const DAV = 'DAV:';
const MOST_BYTES = 256 * 1024;
const MOST_ELEMENTS = 5000;

export interface Element {
  ns: string;
  name: string;
  children: Element[];
  text: string;
  attributes?: Record<string, string>;
}

const bad = (): never => fail(HttpStatus.BAD_REQUEST, 'BAD_XML', 'This is not well-formed XML.');

/** Null: no body. Document types are refused, so nothing can be fetched or blown up with them. */
export function parseXml(source: string): Element | null {
  if (!source.trim()) return null;
  const parser = new SaxesParser({ xmlns: true });
  const open: Element[] = [];
  let root: Element | null = null;
  let count = 0;
  parser.on('error', bad);
  parser.on('doctype', bad);
  parser.on('opentag', (tag) => {
    if ((count += 1) > MOST_ELEMENTS || open.length > 50) bad();
    const element: Element = { ns: tag.uri, name: tag.local, children: [], text: '' };
    const given = Object.values(tag.attributes as Record<string, { local: string; prefix: string; value: string }>).filter((a) => a.prefix !== 'xmlns' && a.local !== 'xmlns');
    if (given.length) element.attributes = Object.fromEntries(given.map((a) => [a.local, a.value]));
    if (open.length) open.at(-1)!.children.push(element);
    else root = element;
    open.push(element);
  });
  const text = (t: string) => {
    if (open.length) open.at(-1)!.text += t;
  };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', () => void open.pop());
  parser.write(source).close();
  return root;
}

export async function readXml(req: Request): Promise<Element | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    if ((size += part.length) > MOST_BYTES) fail(HttpStatus.PAYLOAD_TOO_LARGE, 'TOO_MUCH_DATA', 'This request is too long.');
    parts.push(part);
  }
  return parseXml(Buffer.concat(parts).toString('utf8').replace(/^\uFEFF/, ''));
}

export const child = (e: Element | undefined, name: string) => e?.children.find((c) => c.ns === DAV && c.name === name);

const SIGNS: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Signs that XML cannot carry at all become a question mark. */
export const escapeXml = (s: string) =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '?').replace(/[&<>"']/g, (c) => SIGNS[c]!);

/** `inside` is XML already. */
export function tag(ns: string, name: string, inside = ''): string {
  if (ns === DAV) return inside ? `<d:${name}>${inside}</d:${name}>` : `<d:${name}/>`;
  return `<${name} xmlns="${escapeXml(ns)}"${inside ? `>${inside}</${name}>` : '/>'}`;
}

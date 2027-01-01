import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import { type Collection, COLOUR_VALUES, type CollectionColour } from '@dainas/shared-types';
import { fail, notFound } from '../../common/errors';
import { Turns } from '../../common/turns';
import { Database } from '../../database/database.service';
import { child, DAV, type Element, escapeXml, readXml, tag } from '../dav/xml';
import { UUID } from '../spaces/spaces.service';
import { type CollectionKind, CollectionsService, type Entry, MOST_ENTRY_BYTES } from './collections.service';
import { type Budget, occurrences, readItem, spanOf } from './items';
import { type Line, lines, type Part, parts, read, unescape } from './lines';
import { readWall } from './zones';

const CAL = 'urn:ietf:params:xml:ns:caldav';
const CARD = 'urn:ietf:params:xml:ns:carddav';
const SERVER = 'http://calendarserver.org/ns/';
const APPLE = 'http://apple.com/ns/ical/';
export const WORK_AREAS = ['principals', 'calendars', 'contacts'];
export const WORK_CLASSES = '1, 3, extended-mkcol, calendar-access, addressbook';
export const WORK_METHODS = 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, REPORT, MKCALENDAR, MKCOL';
const AREAS: Record<string, CollectionKind> = { calendars: 'calendar', contacts: 'contacts' };
const AREA_OF: Record<CollectionKind, string> = { calendar: 'calendars', contacts: 'contacts' };
const TOKEN = 'urn:6dainas:sync:';
const MOST_ASKED = 100;
const MOST_NAMES = 5000;
const AT_ONCE = 200;

type Listed = Collection & { revision: string };
type Place =
  | { kind: 'base' }
  | { kind: 'principals' }
  | { kind: 'principal' }
  | { kind: 'home'; of: CollectionKind }
  | { kind: 'collection'; of: CollectionKind; collection: Listed }
  | { kind: 'free'; of: CollectionKind; id: string }
  | { kind: 'entry'; of: CollectionKind; collection: Listed; name: string; entry: Entry | null };
interface Me {
  id: string;
  username: string;
  displayName: string;
  email: string | null;
  /** Of this database. After a restore it is another one, and nobody may go on from a later state. */
  generation: string;
}

const q = (e: Pick<Element, 'ns' | 'name'>) => `${e.ns} ${e.name}`;
const inside = (e: Element | undefined, ns: string, name: string) => e?.children.find((c) => c.ns === ns && c.name === name);
const href = (path: string) => tag(DAV, 'href', escapeXml(path));
const pathOf = (...names: string[]) => `/dav/${names.map(encodeURIComponent).join('/')}`;
const LINES: Record<number, string> = { 200: 'OK', 403: 'Forbidden', 404: 'Not Found', 424: 'Failed Dependency' };
const propstat = (status: number, props: string) => (props ? `<d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 ${status} ${LINES[status]}</d:status></d:propstat>` : '');
const response = (path: string, content: string) => `<d:response>${href(path)}${content}</d:response>`;
const missing = (path: string) => response(path, '<d:status>HTTP/1.1 404 Not Found</d:status>');
const etag = (version: string) => `"${version}"`;
const TYPES = { calendar: 'text/calendar; charset=utf-8', contacts: 'text/vcard; charset=utf-8' };

/**
 * Calendars, tasks and contacts for other programs: CalDAV (RFC 4791), CardDAV (RFC 6352) and the question for changes
 * (RFC 6578). Each program has an app password that opens only this. Texts are given back exactly as they came.
 */
@Injectable()
export class WorkDavService {
  private readonly turns = new Turns(4, 20);
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(CollectionsService) private readonly collections: CollectionsService
  ) {}

  /** `names`: the parts of the address below /dav. Errors are answered by the caller. */
  async answer(req: Request, res: Response, userId: string, names: string[]): Promise<void> {
    const me = await this.whoIs(userId);
    const place = await this.find(me, names);
    res.setHeader('DAV', WORK_CLASSES);
    switch (req.method) {
      case 'GET':
      case 'HEAD':
        return this.get(req, res, place);
      case 'PROPFIND':
        return this.turns.run(userId, () => this.propfind(req, res, me, place));
      case 'REPORT':
        return this.turns.run(userId, () => this.report(req, res, me, place));
      case 'PROPPATCH':
        return this.proppatch(req, res, me, place);
      case 'MKCALENDAR':
      case 'MKCOL':
        return this.make(req, res, me, place);
      case 'PUT':
        return this.put(req, res, me, place);
      case 'DELETE':
        return this.remove(req, res, me, place);
      default:
        return this.notAllowed(res);
    }
  }

  private notAllowed(res: Response): never {
    res.setHeader('Allow', WORK_METHODS);
    return fail(HttpStatus.METHOD_NOT_ALLOWED, 'METHOD_NOT_ALLOWED', 'This is not possible here.');
  }

  private async whoIs(userId: string): Promise<Me> {
    const [r] = await this.db.query(`SELECT username, display_name, email, (SELECT value FROM settings WHERE key = 'generation') AS generation FROM users WHERE id = $1`, [userId]);
    if (!r) notFound();
    return { id: userId, username: String(r['username']), displayName: String(r['display_name']), email: (r['email'] as string | null) ?? null, generation: String(r['generation']) };
  }

  private async find(me: Me, names: string[]): Promise<Place> {
    const [area, second, name, ...more] = names;
    if (area === undefined) return { kind: 'base' };
    if (area === 'principals') {
      if (second === undefined) return { kind: 'principals' };
      return name === undefined && second.toLowerCase() === me.username.toLowerCase() ? { kind: 'principal' } : notFound();
    }
    const of = AREAS[area];
    if (!of || more.length) notFound();
    if (second === undefined) return { kind: 'home', of };
    const collection = (await this.collections.list(me.id, of)).find((c) => c.id === second.toLowerCase());
    if (!collection) return name === undefined ? { kind: 'free', of, id: second.toLowerCase() } : notFound();
    if (name === undefined) return { kind: 'collection', of, collection };
    return { kind: 'entry', of, collection, name, entry: await this.collections.byName(this.db, collection.id, name) };
  }

  private send(res: Response, parts: Iterable<string> | AsyncIterable<string>, root = 'multistatus', status = 207): Promise<void> {
    async function* all() {
      yield `<?xml version="1.0" encoding="utf-8"?>\n<d:${root} xmlns:d="DAV:">`;
      yield* parts;
      yield `</d:${root}>`;
    }
    res.status(status).setHeader('Content-Type', 'application/xml; charset=utf-8');
    return pipeline(Readable.from(all()), res).catch(() => void res.destroy());
  }
  /** An error that programs understand by its name. */
  private async refuse(res: Response, status: number, ns: string, name: string, content = ''): Promise<void> {
    await this.send(res, [tag(ns, name, content)], 'error', status);
  }

  // ── Reading ──

  private async get(req: Request, res: Response, place: Place): Promise<void> {
    if (place.kind !== 'entry') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return void res.end('This address is for programs that know CalDAV or CardDAV, such as the calendar of a phone.\n');
    }
    const { entry } = place;
    if (!entry) notFound();
    res.setHeader('ETag', etag(entry.version));
    if (req.headers['if-none-match']?.split(',').some((e) => e.trim() === etag(entry.version))) return void res.status(304).end();
    // Never shown as a page: it holds what other programs wrote
    res.setHeader('Content-Type', TYPES[place.of]);
    res.setHeader('Content-Disposition', 'attachment');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Length', String(Buffer.byteLength(entry.data)));
    res.end(req.method === 'HEAD' ? undefined : entry.data);
  }

  private tokenOf(me: Me, c: Pick<Listed, 'revision'>): string {
    return `${TOKEN}${me.generation}:${c.revision}`;
  }

  private address(me: Me, place: Exclude<Place, { kind: 'free' }>): string {
    if (place.kind === 'base') return '/dav/';
    if (place.kind === 'principals') return '/dav/principals/';
    if (place.kind === 'principal') return `${pathOf('principals', me.username)}/`;
    if (place.kind === 'home') return `${pathOf(AREA_OF[place.of])}/`;
    if (place.kind === 'collection') return `${pathOf(AREA_OF[place.of], place.collection.id)}/`;
    return pathOf(AREA_OF[place.of], place.collection.id, place.name);
  }

  /** Name and value, which is XML. What is asked for seldom is in `quiet`, and not in the answer to "all". */
  private properties(me: Me, place: Exclude<Place, { kind: 'free' | 'entry' }>): Map<string, string> {
    const has = new Map<string, string>();
    const put = (ns: string, name: string, value: string) => has.set(`${ns} ${name}`, value);
    const principal = href(`${pathOf('principals', me.username)}/`);
    const collection = tag(DAV, 'collection');
    put(DAV, 'current-user-principal', principal);
    put(DAV, 'principal-collection-set', href('/dav/principals/'));
    const shared = place.kind === 'collection' ? place.collection : null;
    const rights = ['read', 'read-current-user-privilege-set', ...(shared ? ['write-content', 'bind', 'unbind'] : []), ...(shared?.canManage || place.kind === 'home' ? ['write', 'write-properties'] : [])];
    put(DAV, 'current-user-privilege-set', rights.map((r) => tag(DAV, 'privilege', tag(DAV, r))).join(''));
    put(DAV, 'owner', principal);
    put(DAV, 'resourcetype', collection);
    if (place.kind === 'base' || place.kind === 'principals') put(DAV, 'displayname', '6DAiNAS Cloud');
    if (place.kind === 'base' || place.kind === 'principal') {
      // Some programs ask for the folders at once, without looking for the person first
      put(CAL, 'calendar-home-set', href('/dav/calendars/'));
      put(CARD, 'addressbook-home-set', href('/dav/contacts/'));
    }
    if (place.kind === 'principal') {
      put(DAV, 'displayname', escapeXml(me.displayName));
      put(DAV, 'resourcetype', collection + tag(DAV, 'principal'));
      put(DAV, 'principal-URL', principal);
      put(CAL, 'calendar-user-type', 'INDIVIDUAL');
      put(CAL, 'calendar-user-address-set', (me.email ? href(`mailto:${me.email}`) : '') + principal);
      put(SERVER, 'email-address-set', me.email ? tag(SERVER, 'email-address', escapeXml(me.email)) : '');
    }
    if (place.kind === 'home') put(DAV, 'displayname', place.of === 'calendar' ? 'Calendars' : 'Contacts');
    if (place.kind === 'collection') {
      const c = place.collection;
      const calendar = place.of === 'calendar';
      put(DAV, 'displayname', escapeXml(c.space.kind === 'personal' ? c.name : `${c.name} (${c.space.name})`));
      put(DAV, 'resourcetype', collection + (calendar ? tag(CAL, 'calendar') : tag(CARD, 'addressbook')));
      put(DAV, 'sync-token', this.tokenOf(me, c));
      put(SERVER, 'getctag', this.tokenOf(me, c));
      put(DAV, 'supported-report-set', ['sync-collection', ...(calendar ? ['calendar-query', 'calendar-multiget'] : ['addressbook-query', 'addressbook-multiget'])]
        .map((name) => tag(DAV, 'supported-report', tag(DAV, 'report', tag(name.startsWith('cal') ? CAL : name.startsWith('add') ? CARD : DAV, name)))).join(''));
      if (calendar) {
        put(CAL, 'supported-calendar-component-set', `<comp xmlns="${CAL}" name="VEVENT"/><comp xmlns="${CAL}" name="VTODO"/>`);
        put(CAL, 'supported-calendar-data', `<calendar-data xmlns="${CAL}" content-type="text/calendar" version="2.0"/>`);
        put(CAL, 'max-resource-size', String(MOST_ENTRY_BYTES));
        put(APPLE, 'calendar-color', `${COLOUR_VALUES[c.colour].toUpperCase()}FF`);
      } else {
        put(CARD, 'supported-address-data', `<address-data-type xmlns="${CARD}" content-type="text/vcard" version="3.0"/><address-data-type xmlns="${CARD}" content-type="text/vcard" version="4.0"/>`);
        put(CARD, 'max-resource-size', String(MOST_ENTRY_BYTES));
      }
    }
    return has;
  }

  private entryProperties(of: CollectionKind, e: { version: string; kind: Entry['kind']; bytes: number; updatedAt?: Date }, data?: string): Map<string, string> {
    const has = new Map<string, string>([
      [`${DAV} getetag`, escapeXml(etag(e.version))],
      [`${DAV} getcontenttype`, TYPES[of] + (e.kind === 'contact' ? '' : `; component=${e.kind === 'event' ? 'vevent' : 'vtodo'}`)],
      [`${DAV} getcontentlength`, String(e.bytes)],
      [`${DAV} resourcetype`, '']
    ]);
    if (e.updatedAt) has.set(`${DAV} getlastmodified`, e.updatedAt.toUTCString());
    // XML would make one line end of two, and the text would no longer be the one of this version
    if (data !== undefined) has.set(of === 'calendar' ? `${CAL} calendar-data` : `${CARD} address-data`, escapeXml(data).replace(/\r/g, '&#13;'));
    return has;
  }

  private props(has: Map<string, string>, wanted: Element[] | null): string {
    const asked = wanted ?? [...has.keys()].filter((k) => k.startsWith(`${DAV} `) && !['current-user-privilege-set', 'supported-report-set', 'principal-collection-set', 'owner'].includes(k.slice(DAV.length + 1))).map((k) => ({ ns: DAV, name: k.slice(DAV.length + 1) }));
    const [found, not] = [[] as string[], [] as string[]];
    for (const p of asked) {
      const value = has.get(q(p));
      if (value === undefined) not.push(tag(p.ns, p.name));
      else found.push(tag(p.ns, p.name, value));
    }
    return propstat(200, found.join('')) + propstat(404, not.join('')) || propstat(200, ' ');
  }

  private wanted(body: Element | null | undefined): Element[] | null {
    const list = child(body ?? undefined, 'prop')?.children ?? null;
    if (list && (list.length > MOST_ASKED || list.reduce((n, p) => n + p.ns.length + p.name.length, 0) > 8192)) fail(HttpStatus.PAYLOAD_TOO_LARGE, 'TOO_MANY_PROPERTIES', 'Ask for fewer properties at once.');
    return list;
  }

  private async propfind(req: Request, res: Response, me: Me, place: Place): Promise<void> {
    if (place.kind === 'free' || (place.kind === 'entry' && !place.entry)) notFound();
    const depth = String(req.headers.depth ?? 'infinity').toLowerCase();
    if (depth !== '0' && depth !== '1') return this.refuse(res, 403, DAV, 'propfind-finite-depth');
    const body = await readXml(req);
    if (body && (body.ns !== DAV || body.name !== 'propfind')) fail(HttpStatus.BAD_REQUEST, 'BAD_XML', 'This is no question for properties.');
    const wanted = this.wanted(body);
    if (place.kind === 'entry') {
      const e = place.entry!;
      const [listed] = (await this.collections.names(place.collection.id)).filter((n) => n.name === e.name);
      return this.send(res, [response(this.address(me, place), this.props(this.entryProperties(place.of, listed ?? notFound()), wanted))]);
    }
    const out = [response(this.address(me, place), this.props(this.properties(me, place), wanted))];
    const add = (p: Exclude<Place, { kind: 'free' | 'entry' }>) => out.push(response(this.address(me, p), this.props(this.properties(me, p), wanted)));
    if (depth === '1') {
      if (place.kind === 'base') for (const p of [{ kind: 'principals' }, { kind: 'home', of: 'calendar' }, { kind: 'home', of: 'contacts' }] as const) add(p);
      if (place.kind === 'principals') add({ kind: 'principal' });
      if (place.kind === 'home') for (const collection of await this.collections.list(me.id, place.of)) add({ kind: 'collection', of: place.of, collection });
      if (place.kind === 'collection') {
        const { of, collection } = place;
        for (const e of await this.collections.names(collection.id)) out.push(response(pathOf(AREA_OF[of], collection.id, e.name), this.props(this.entryProperties(of, e), wanted)));
      }
    }
    return this.send(res, out);
  }

  // ── Questions ──

  private async report(req: Request, res: Response, me: Me, place: Place): Promise<void> {
    const body = await readXml(req);
    if (!body) fail(HttpStatus.BAD_REQUEST, 'BAD_XML', 'The question is missing.');
    const wanted = this.wanted(body);
    if (place.kind !== 'collection') {
      // Who is that? Only the person who asks is ever found.
      if (body.ns === DAV && body.name === 'principal-search-property-set') return this.send(res, [], 'principal-search-property-set', 200);
      if (body.ns === DAV && ['principal-property-search', 'principal-match'].includes(body.name)) return this.send(res, []);
      return this.refuse(res, 403, DAV, 'supported-report');
    }
    const { of, collection } = place;
    const ns = of === 'calendar' ? CAL : CARD;
    const withData = wanted?.some((p) => p.ns === ns && (p.name === 'calendar-data' || p.name === 'address-data')) ?? false;
    const one = (e: Entry) => response(pathOf(AREA_OF[of], collection.id, e.name), this.props(this.entryProperties(of, { ...e, bytes: Buffer.byteLength(e.data) }, withData ? e.data : undefined), wanted));
    if (q(body) === `${DAV} sync-collection`) return this.changes(res, me, place, body, one);
    if (q(body) === `${ns} ${of === 'calendar' ? 'calendar' : 'addressbook'}-multiget`) {
      const asked = body.children.filter((c) => c.ns === DAV && c.name === 'href').map((c) => c.text.trim());
      if (asked.length > MOST_NAMES) fail(HttpStatus.PAYLOAD_TOO_LARGE, 'TOO_MANY', `Ask for up to ${MOST_NAMES} entries at once.`);
      const names = asked.map((h) => ({ h, name: this.nameIn(h, of, collection.id) }));
      return this.send(res, this.pieces(collection.id, names.flatMap((n) => (n.name ? [n.name] : [])), one, names.filter((n) => !n.name).map((n) => missing(n.h)), (name) => missing(pathOf(AREA_OF[of], collection.id, name))));
    }
    if (q(body) === `${ns} ${of === 'calendar' ? 'calendar' : 'addressbook'}-query`) {
      const filter = inside(body, ns, 'filter');
      const fits = of === 'calendar' ? calendarFilter(filter) : cardFilter(filter);
      if (!fits) return this.refuse(res, 403, ns, 'supported-filter');
      const all = (await this.collections.names(collection.id)).map((n) => n.name);
      return this.send(res, this.pieces(collection.id, all, (e) => (fits(e) ? one(e) : '')));
    }
    return this.refuse(res, 403, DAV, 'supported-report');
  }

  /** The name of an entry in this collection. Whole addresses are allowed too. */
  private nameIn(address: string, of: CollectionKind, id: string): string | null {
    try {
      const path = URL.canParse(address) ? new URL(address).pathname : address;
      const names = path.split('/').filter(Boolean).map((p) => decodeURIComponent(p).normalize('NFC'));
      return names.length === 4 && names[0] === 'dav' && names[1] === AREA_OF[of] && names[2]!.toLowerCase() === id ? names[3]! : null;
    } catch {
      return null;
    }
  }

  /** Some at a time, so that a large calendar does not have to fit into memory. */
  private async *pieces(id: string, names: string[], one: (e: Entry) => string, first: string[] = [], lost: (name: string) => string = () => ''): AsyncGenerator<string> {
    yield* first;
    for (let i = 0; i < names.length; i += AT_ONCE) {
      const some = names.slice(i, i + AT_ONCE);
      const found = new Map((await this.collections.byNames(id, some)).map((e) => [e.name, e]));
      yield some.map((n) => (found.has(n) ? one(found.get(n)!) : lost(n))).join('') || ' ';
    }
  }

  private async changes(res: Response, me: Me, place: Place & { kind: 'collection' }, body: Element, one: (e: Entry) => string): Promise<void> {
    const { of, collection } = place;
    const token = child(body, 'sync-token')?.text.trim() ?? '';
    let names: string[];
    let [gone, revision] = [[] as string[], collection.revision];
    if (token) {
      const known = new RegExp(`^${TOKEN}([0-9a-f-]{36}):(\\d{1,18})$`).exec(token);
      const since = known?.[1] === me.generation ? await this.collections.since(me.id, of, collection.id, known[2]!) : null;
      // The program then asks for everything
      if (!since) return this.refuse(res, 403, DAV, 'valid-sync-token');
      ({ changed: names, gone, revision } = since);
    } else names = (await this.collections.names(collection.id)).map((n) => n.name);
    const limit = Number(child(child(body, 'limit'), 'nresults')?.text ?? Infinity);
    if (names.length + gone.length > limit) return this.refuse(res, 507, DAV, 'number-of-matches-within-limits');
    const path = (name: string) => pathOf(AREA_OF[of], collection.id, name);
    const pieces = this.pieces(collection.id, names, one, gone.map((n) => missing(path(n))), (n) => missing(path(n)));
    const last = this.tokenOf(me, { revision });
    async function* all() {
      yield* pieces;
      yield tag(DAV, 'sync-token', last);
    }
    return this.send(res, all());
  }

  // ── Changing ──

  private async body(req: Request): Promise<string> {
    const pieces: Buffer[] = [];
    let size = 0;
    for await (const piece of req as AsyncIterable<Buffer>) {
      if ((size += piece.length) > MOST_ENTRY_BYTES) fail(HttpStatus.PAYLOAD_TOO_LARGE, 'ENTRY_TOO_LARGE', 'One entry can have up to 1 MB.');
      pieces.push(piece);
    }
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(pieces));
    } catch {
      return fail(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'BAD_ENTRY', 'This text is not in UTF-8.');
    }
  }

  /** The state that the program knows. Without a word the last one wins, as these programs expect it. */
  private expected(req: Request, entry: Entry | null): string | null | undefined {
    const { 'if-match': match, 'if-none-match': none } = req.headers;
    const failed = (): never => fail(HttpStatus.PRECONDITION_FAILED, 'CONDITION_FAILED', 'This was changed in the meantime.');
    if (none?.trim() === '*') return entry ? failed() : null;
    if (match === undefined) return undefined;
    if (!entry || (match.trim() !== '*' && !match.split(',').some((e) => e.trim().replace(/^W\//, '') === etag(entry.version)))) return failed();
    return entry.version;
  }

  private async put(req: Request, res: Response, me: Me, place: Place): Promise<void> {
    if (place.kind !== 'entry') return this.notAllowed(res);
    if (Buffer.byteLength(place.name) > 255 || place.name.includes('\0')) fail(HttpStatus.BAD_REQUEST, 'BAD_ADDRESS', 'This name is too long.');
    const expected = this.expected(req, place.entry);
    const data = await this.body(req);
    try {
      const entry = await this.collections.hold(me.id, place.of, place.collection.id, (tx, held) => this.collections.put(tx, held, place.name, data, expected));
      res.setHeader('ETag', etag(entry.version));
      res.status(entry.isNew ? 201 : 204).end();
    } catch (err) {
      const { code, details } = (err instanceof HttpException ? err.getResponse() : {}) as { code?: string; details?: { name?: string } };
      const ns = place.of === 'calendar' ? CAL : CARD;
      if (code === 'UID_TAKEN') return this.refuse(res, 409, ns, 'no-uid-conflict', href(pathOf(AREA_OF[place.of], place.collection.id, details?.name ?? '')));
      if (code === 'BAD_ENTRY') return this.refuse(res, 403, ns, place.of === 'calendar' ? 'valid-calendar-data' : 'valid-address-data');
      if (code === 'CHANGED_MEANWHILE') fail(HttpStatus.PRECONDITION_FAILED, 'CONDITION_FAILED', 'This was changed in the meantime.');
      throw err;
    }
  }

  private async remove(req: Request, res: Response, me: Me, place: Place): Promise<void> {
    if (place.kind === 'free') notFound();
    if (place.kind === 'collection') await this.collections.remove(me.id, place.of, place.collection.id);
    else if (place.kind === 'entry') {
      if (!place.entry) notFound();
      const expected = this.expected(req, place.entry);
      await this.collections.hold(me.id, place.of, place.collection.id, (tx, held) => this.collections.drop(tx, held, place.name, expected)).catch((err: unknown) => {
        if (err instanceof HttpException && err.getStatus() === 409) fail(HttpStatus.PRECONDITION_FAILED, 'CONDITION_FAILED', 'This was changed in the meantime.');
        throw err;
      });
    } else return this.notAllowed(res);
    res.status(204).end();
  }

  private async make(req: Request, res: Response, me: Me, place: Place): Promise<void> {
    if (place.kind !== 'free') return this.notAllowed(res);
    if (!UUID.test(place.id)) fail(HttpStatus.FORBIDDEN, 'BAD_ADDRESS', 'A new calendar needs a UUID as its address. Or make it in the browser.');
    const body = await readXml(req);
    const set = (body?.children ?? []).filter((c) => c.ns === DAV && c.name === 'set').flatMap((c) => child(c, 'prop')?.children ?? []);
    const type = set.find((p) => q(p) === `${DAV} resourcetype`)?.children ?? [];
    const wanted: CollectionKind | null = type.some((t) => q(t) === `${CARD} addressbook`) ? 'contacts' : req.method === 'MKCALENDAR' || type.some((t) => q(t) === `${CAL} calendar`) ? 'calendar' : null;
    if (wanted !== place.of) fail(HttpStatus.FORBIDDEN, 'OTHER_KIND', place.of === 'calendar' ? 'Only calendars can be made here.' : 'Only address books can be made here.');
    const name = set.find((p) => q(p) === `${DAV} displayname`)?.text.replace(/\s+/g, ' ').trim().slice(0, 100) || (wanted === 'calendar' ? 'Calendar' : 'Contacts');
    const colour = nearest(set.find((p) => q(p) === `${APPLE} calendar-color`)?.text);
    await this.collections.create(me.id, wanted!, { name, ...(colour ? { colour } : {}) }, place.id).catch((err: unknown) => {
      if ((err as { code?: string }).code === '23505') return this.notAllowed(res);
      throw err;
    });
    res.status(201).end();
  }

  /** Name and colour. Everything else is refused, so that no program believes it was kept. */
  private async proppatch(req: Request, res: Response, me: Me, place: Place): Promise<void> {
    if (place.kind === 'free') notFound();
    const body = await readXml(req);
    if (!body || q(body) !== `${DAV} propertyupdate`) fail(HttpStatus.BAD_REQUEST, 'BAD_XML', 'This is no change of properties.');
    const changes = body.children.filter((c) => c.ns === DAV && ['set', 'remove'].includes(c.name)).flatMap((c) => (child(c, 'prop')?.children ?? []).map((p) => ({ ...p, set: c.name === 'set' })));
    if (changes.length > MOST_ASKED) fail(HttpStatus.PAYLOAD_TOO_LARGE, 'TOO_MANY_PROPERTIES', 'Change fewer properties at once.');
    const own = place.kind === 'collection' && place.collection.canManage ? place.collection : null;
    const next: { name?: string; colour?: CollectionColour } = {};
    const bad = changes.filter((p) => {
      if (!own || !p.set) return true;
      if (q(p) === `${DAV} displayname` && p.text.trim()) {
        const text = p.text.replace(/\s+/g, ' ').trim();
        // The name of the workspace is put behind it for programs only
        const end = ` (${own.space.name})`;
        next.name = (own.space.kind !== 'personal' && text.endsWith(end) ? text.slice(0, -end.length) : text).slice(0, 100) || own.name;
        return false;
      }
      const colour = q(p) === `${APPLE} calendar-color` ? nearest(p.text) : null;
      if (colour) next.colour = colour;
      return !colour;
    });
    if (!bad.length && own) await this.collections.change(me.id, place.kind === 'collection' ? place.of : 'calendar', own.id, next);
    const names = (some: Element[]) => some.map((p) => tag(p.ns, p.name)).join('');
    const good = changes.filter((p) => !bad.includes(p));
    return this.send(res, [response(this.address(me, place), bad.length ? propstat(403, names(bad)) + propstat(424, names(good)) : propstat(200, names(good) || ' '))]);
  }
}

/** Our colour that comes closest to `#FF2968FF`. */
function nearest(text: string | undefined): CollectionColour | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/i.exec(text?.trim() ?? '');
  if (!m) return null;
  const [r, g, b] = m.slice(1, 4).map((h) => Number.parseInt(h, 16)) as [number, number, number];
  const far = (hex: string) => [r, g, b].reduce((n, v, i) => n + (v - Number.parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16)) ** 2, 0);
  return (Object.entries(COLOUR_VALUES) as Array<[CollectionColour, string]>).sort((x, y) => far(x[1]) - far(y[1]))[0]![0];
}

// ── Filters ──

type Fits = (e: Entry) => boolean;
const attribute = (e: Element, name: string) => e.attributes?.[name];

/** `text-match` with its ways to compare. Null: a way that is not known here. */
function textMatch(e: Element): ((value: string) => boolean) | null {
  const [collation, type] = [attribute(e, 'collation') ?? 'i;ascii-casemap', attribute(e, 'match-type') ?? 'contains'];
  const fold = (s: string) => (collation === 'i;octet' ? s : s.normalize('NFC').toLowerCase());
  const wanted = fold(e.text);
  const ways: Record<string, (v: string) => boolean> = { contains: (v) => v.includes(wanted), equals: (v) => v === wanted, 'starts-with': (v) => v.startsWith(wanted), 'ends-with': (v) => v.endsWith(wanted) };
  const way = ways[type];
  if (!way || !['i;octet', 'i;ascii-casemap', 'i;unicode-casemap', 'default'].includes(collation)) return null;
  return (v) => way(fold(v)) !== (attribute(e, 'negate-condition') === 'yes');
}

type LineTest = (all: Line[]) => boolean;
/** `prop-filter`, which both standards have in almost the same words. */
function propFilter(e: Element): LineTest | null {
  const known = (e.children.length === 1 && e.children[0]!.name) || '';
  if (known === 'is-not-defined') return (all) => !all.length;
  const tests: LineTest[] = [];
  for (const c of e.children) {
    if (c.name === 'text-match') {
      const fits = textMatch(c);
      if (!fits) return null;
      // Without a match at all a negation is true too
      const negated = attribute(c, 'negate-condition') === 'yes';
      tests.push((all) => (negated ? all.every((l) => fits(unescape(l.value))) : all.some((l) => fits(unescape(l.value)))));
    } else if (c.name === 'param-filter') {
      const name = (attribute(c, 'name') ?? '').toUpperCase();
      const [first] = c.children;
      if (!first) tests.push((all) => all.some((l) => l.params.has(name)));
      else if (first.name === 'is-not-defined') tests.push((all) => all.some((l) => !l.params.has(name)));
      else {
        const fits = first.name === 'text-match' ? textMatch(first) : null;
        if (!fits) return null;
        tests.push((all) => all.some((l) => (l.params.get(name) ?? []).some(fits)));
      }
    } else return null;
  }
  if (!tests.length) return (all) => all.length > 0;
  return attribute(e, 'test') === 'anyof' ? (all) => tests.some((t) => t(all)) : (all) => tests.every((t) => t(all));
}

function cardFilter(filter: Element | undefined): Fits | null {
  const tests: Array<(p: Part) => boolean> = [];
  for (const e of filter?.children ?? []) {
    const test = e.name === 'prop-filter' ? propFilter(e) : null;
    if (!test) return null;
    const name = (attribute(e, 'name') ?? '').toUpperCase().replace(/^.*\./, '');
    tests.push((p) => test(lines(p, name)));
  }
  if (!tests.length) return () => true;
  const all = attribute(filter!, 'test') === 'allof';
  return (e) => {
    const card = read(e.data);
    return all ? tests.every((t) => t(card)) : tests.some((t) => t(card));
  };
}

function calendarFilter(filter: Element | undefined): Fits | null {
  const root = inside(filter, CAL, 'comp-filter');
  if (!root || attribute(root, 'name')?.toUpperCase() !== 'VCALENDAR') return null;
  const comps = root.children.filter((c) => c.name === 'comp-filter');
  if (comps.length !== root.children.length || comps.length > 1) return null;
  const comp = comps[0];
  if (!comp) return () => true;
  const name = attribute(comp, 'name')?.toUpperCase() ?? '';
  const kind = { VEVENT: 'event', VTODO: 'task' }[name];
  // A calendar that could hold other things has none of them
  if (!kind) return comp.children[0]?.name === 'is-not-defined' ? () => true : () => false;
  const tests: Array<(e: Entry) => boolean> = [];
  const budget: Budget = { steps: 400_000 };
  for (const c of comp.children) {
    if (c.name === 'is-not-defined') return (e) => e.kind !== kind;
    if (c.name === 'time-range') {
      const edge = (key: string, other: number) => (attribute(c, key) ? readWall(attribute(c, key)) : other);
      const [from, to] = [edge('start', Date.UTC(1900, 0, 1)), edge('end', Date.UTC(2200, 0, 1))];
      if (from === null || to === null) return null;
      tests.push((e) => {
        const item = readItem(e.data);
        // A task without a time fits every time
        if (kind === 'task' && item.master && !spanOf(item, item.master)) return true;
        const before = budget.steps;
        if (before <= 0) return true;
        const found = occurrences(item, from, to, 'UTC', budget).length > 0;
        // Too much to work out: rather one too many than one that is missed
        return found || Boolean(budget.cut && budget.steps <= 0);
      });
    } else if (c.name === 'prop-filter') {
      const test = propFilter(c);
      if (!test) return null;
      const prop = (attribute(c, 'name') ?? '').toUpperCase();
      tests.push((e) => parts(read(e.data), name).some((p) => test(lines(p, prop))));
    } else if (c.name === 'comp-filter') {
      const inner = (attribute(c, 'name') ?? '').toUpperCase();
      const none = c.children[0]?.name === 'is-not-defined';
      if (c.children.length && !none && c.children[0]?.name !== 'time-range') return null;
      tests.push((e) => parts(read(e.data), name).some((p) => parts(p, inner).length > 0) !== none);
    } else return null;
  }
  return (e) => e.kind === kind && tests.every((t) => t(e));
}

import { type IncomingHttpHeaders } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import { type AppOpens, type FileItem, MOST_LOCK_MINUTES, redactString, type Space } from '@dainas/shared-types';
import { fail, notFound } from '../../common/errors';
import { holder } from '../../common/holder';
import { Turns } from '../../common/turns';
import { APP_CONFIG, type AppConfig } from '../../config';
import { AppPasswordsService } from '../auth/app-passwords.service';
import { sendContent } from '../files/content';
import { FilesService, nameKey } from '../files/files.service';
import { type HeldLock, LocksService } from '../files/locks.service';
import { SharesService } from '../shares/shares.service';
import { SpacesService } from '../spaces/spaces.service';
import { WORK_AREAS, WORK_CLASSES, WORK_METHODS, WorkDavService } from '../work/work-dav.service';
import { parseIf, parseTimeout } from './conditions';
import { child, DAV, type Element, escapeXml, readXml, tag } from './xml';

const BASE = ['dav', 'files'];
const MINE = 'My files';
const SHARED = 'Shared with me';
const TOKEN = 'opaquelocktoken:';
const METHODS = 'OPTIONS, GET, HEAD, PUT, DELETE, MKCOL, COPY, MOVE, PROPFIND, PROPPATCH, LOCK, UNLOCK';
const WINDOWS = 'urn:schemas-microsoft-com:';
/** Explorer sets these on everything it copies, and calls the copy failed if they are refused. */
const WINDOWS_TIMES = ['Win32LastModifiedTime', 'Win32CreationTime', 'Win32LastAccessTime', 'Win32FileAttributes'];

/** What an address stands for. `names` are the parts of the address below /dav/files. */
type Place = { names: string[] } & (
  | { kind: 'base' } // /dav itself
  | { kind: 'root' }
  | { kind: 'space'; space: Space }
  | { kind: 'shared' }
  /** `top`: shared by somebody else, and not only something inside of that. */
  | { kind: 'item'; item: FileItem; space: Space | null; top: boolean }
  /** Nothing has this name yet, but the folder is there. Null: nothing can be made there. */
  | { kind: 'free'; name: string; into: Folder | null }
);
/** `space` null: inside something that was shared. */
interface Folder {
  space: Space | null;
  parentId: string | null;
}

/** Every property that is not there is named again for each file, so long questions would make endless answers. */
const MOST_ASKED = 100;
const MOST_ASKED_SIGNS = 8 * 1024;
const mustBeShort = (some: Element[]) => {
  if (some.length > MOST_ASKED || some.reduce((n, p) => n + p.ns.length + p.name.length, 0) > MOST_ASKED_SIGNS) {
    fail(HttpStatus.PAYLOAD_TOO_LARGE, 'TOO_MANY_PROPERTIES', 'Ask for fewer properties at once.');
  }
};

const isFolder = (p: Place) => p.kind !== 'free' && (p.kind !== 'item' || p.item.kind === 'folder');
const etagOf = (item: FileItem) => `"${item.sha256 ?? ''}"`;
const encode = (names: string[], folder: boolean) => `/${[...BASE, ...names].map(encodeURIComponent).join('/')}${folder ? '/' : ''}`;
const document = (inside: string) => `<?xml version="1.0" encoding="utf-8"?>\n${inside}`;
const response = (href: string, inside: string) => `<d:response><d:href>${escapeXml(href)}</d:href>${inside}</d:response>`;
const LINES: Record<number, string> = { 200: 'OK', 403: 'Forbidden', 404: 'Not Found', 424: 'Failed Dependency' };
const propstat = (status: number, inside: string) => (inside ? `<d:propstat><d:prop>${inside}</d:prop><d:status>HTTP/1.1 ${status} ${LINES[status]}</d:status></d:propstat>` : '');

/**
 * Files for programs that know WebDAV (RFC 4918, class 1 and 2). It has no rules of its own: whatever changes something
 * goes through the same services as the API, so the same access, limits, versions, trash and locks hold.
 */
@Injectable()
export class DavService {
  private readonly logger = new Logger(DavService.name);
  private readonly listings = new Turns(4, 40);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(AppPasswordsService) private readonly passwords: AppPasswordsService,
    @Inject(FilesService) private readonly files: FilesService,
    @Inject(LocksService) private readonly locks: LocksService,
    @Inject(SharesService) private readonly shares: SharesService,
    @Inject(SpacesService) private readonly spaces: SpacesService,
    @Inject(WorkDavService) private readonly work: WorkDavService
  ) {}

  async handle(req: Request, res: Response): Promise<void> {
    try {
      await this.answer(req, res);
    } catch (err) {
      this.refuse(req, res, err);
    }
  }

  private refuse(req: Request, res: Response, err: unknown): void {
    let [status, code, message]: [number, string, string] = [500, 'INTERNAL_ERROR', 'An unexpected error occurred.'];
    if (err instanceof HttpException) {
      status = err.getStatus();
      const said = err.getResponse() as { code?: string; message?: string };
      [code, message] = [said.code ?? '', said.message ?? err.message];
      if (['NAME_TAKEN', 'VERSION_CONFLICT', 'ITEM_CHANGED'].includes(code)) status = 412;
      if (code === 'MOVE_INTO_ITSELF' || code === 'COPY_INTO_ITSELF') status = 403;
    } else if (err instanceof ZodError) {
      [status, code, message] = [400, 'VALIDATION_ERROR', err.issues.map((i) => i.message).join(' ')];
    } else if (['40P01', '23503'].includes((err as { code?: string } | null)?.code ?? '')) {
      [status, code, message] = [503, 'BUSY', 'Two changes got in the way of each other. Try again.'];
      res.setHeader('Retry-After', '1');
    } else {
      // Without the address: it holds the names of files
      this.logger.error(`WebDAV ${req.method}: ${redactString(err instanceof Error ? err.message : 'unknown error')}`);
    }
    if (res.headersSent) return void res.destroy();
    const locked = status === 423 ? `<d:lock-token-submitted><d:href>${escapeXml(req.originalUrl)}</d:href></d:lock-token-submitted>` : '';
    this.xml(res, status, `<d:error xmlns:d="DAV:" xmlns:s="urn:6dainas">${locked}<s:code>${escapeXml(code)}</s:code><s:message>${escapeXml(message)}</s:message></d:error>`);
  }

  private xml(res: Response, status: number, body: string): void {
    res.status(status).setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.end(document(body));
  }

  private async answer(req: Request, res: Response): Promise<void> {
    // Programs send neither. A page of somebody else must not use a password that the browser has kept.
    const { origin, 'sec-fetch-site': site } = req.headers;
    if ((site && site !== 'same-origin' && site !== 'none') || (origin && !this.isOurs(origin, req.headers))) {
      fail(HttpStatus.FORBIDDEN, 'CROSS_SITE_BLOCKED', 'This request came from another page and was refused.');
    }
    if (req.method === 'OPTIONS') {
      // Also without a password: Windows asks this first
      const files = /^\/dav\/files(\/|$)/.test(req.originalUrl);
      res.setHeader('DAV', files ? '1, 2' : WORK_CLASSES);
      res.setHeader('MS-Author-Via', 'DAV');
      res.setHeader('Allow', files ? METHODS : WORK_METHODS);
      return void res.status(200).setHeader('Content-Length', '0').end();
    }
    const who = await this.signIn(req);
    if (!who) {
      res.setHeader('WWW-Authenticate', 'Basic realm="6DAiNAS Cloud", charset="UTF-8"');
      fail(HttpStatus.UNAUTHORIZED, 'APP_PASSWORD_REQUIRED', 'Use your username and an app password. You make one in Settings, Other apps. The password of your account does not work here.');
    }
    const { userId, opens } = who;
    const names = this.namesOf(req.originalUrl);
    const isWork = WORK_AREAS.includes(names[0] ?? '');
    if (opens === 'work' ? names[0] === BASE[1] : isWork) {
      fail(HttpStatus.FORBIDDEN, 'OTHER_APP_PASSWORD', opens === 'work' ? 'This app password opens calendars and contacts, not files.' : 'This app password opens files. Make another one for calendars and contacts, in Settings, Other apps.');
    }
    if (opens === 'work') return this.work.answer(req, res, userId, names);
    const lists = req.headers.if ? parseIf(String(req.headers.if)) : [];
    // The one of this request, so that locks know who comes
    holder.getStore()!.tokens = new Set(lists.flatMap((l) => l.conditions).flatMap((c) => (!c.not && c.token?.startsWith(TOKEN) ? [c.token.slice(TOKEN.length)] : [])));
    const place = await this.find(userId, names);
    if (lists.length) await this.mustHold(userId, place, lists);
    this.mustMatch(req, place);
    switch (req.method) {
      case 'GET':
      case 'HEAD':
        return this.get(req, res, userId, place);
      case 'PROPFIND':
        return this.listings.run(userId, () => this.propfind(req, res, userId, place));
      case 'PROPPATCH':
        return this.proppatch(req, res, userId, place);
      case 'PUT':
        return this.put(req, res, userId, place);
      case 'MKCOL':
        return this.mkcol(req, res, userId, place);
      case 'DELETE':
        return this.remove(req, res, userId, place);
      case 'COPY':
      case 'MOVE':
        return this.transfer(req, res, userId, place);
      case 'LOCK':
        return this.lock(req, res, userId, place);
      case 'UNLOCK':
        return this.unlock(req, res, userId, place);
      default:
        return this.notAllowed(res);
    }
  }

  private notAllowed(res: Response): never {
    res.setHeader('Allow', METHODS);
    return fail(HttpStatus.METHOD_NOT_ALLOWED, 'METHOD_NOT_ALLOWED', 'This is not possible here.');
  }

  private isOurs(origin: string, headers: IncomingHttpHeaders): boolean {
    return origin === this.config.webOrigin || (URL.canParse(origin) && new URL(origin).host === headers.host);
  }

  private async signIn(req: Request): Promise<{ userId: string; opens: AppOpens } | null> {
    const given = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!given) return null;
    const text = Buffer.from(given, 'base64').toString('utf8');
    const colon = text.indexOf(':');
    if (colon < 0 || text.includes('\0')) return null;
    // Windows puts the name of a computer or domain in front
    const found = await this.passwords.signIn(text.slice(0, colon).replace(/^.*\\/, ''), text.slice(colon + 1));
    if (!found) return null;
    holder.getStore()!.app = found.id;
    return found;
  }

  // ── Addresses ──

  /** The names below /dav, or 400. macOS sends accents apart from their letters. */
  private namesOf(address: string): string[] {
    const bad = (): never => fail(HttpStatus.BAD_REQUEST, 'BAD_ADDRESS', 'This address cannot be read.');
    let names: string[];
    try {
      names = address.replace(/[?#].*$/, '').split('/').filter(Boolean).map((part) => decodeURIComponent(part).normalize('NFC'));
    } catch {
      return bad();
    }
    if (names[0] !== BASE[0] || names.some((n) => n === '.' || n === '..' || /[/\0]/.test(n))) return bad();
    return names.slice(1);
  }

  private async find(userId: string, names: string[]): Promise<Place> {
    if (!names.length) return { kind: 'base', names: [] };
    const [area, top, ...rest] = names;
    if (area !== BASE[1]) notFound();
    if (top === undefined) return { kind: 'root', names: [] };
    const here = names.slice(1);
    if (top === SHARED) {
      if (!rest.length) return { kind: 'shared', names: here };
      const root = (await this.sharedItems(userId)).find((s) => nameKey(s.name) === nameKey(rest[0]!));
      if (!root) return this.free(rest, here, null);
      if (rest.length === 1) return { kind: 'item', item: await this.files.get(userId, root.id), space: null, top: true, names: here };
      return this.walk(userId, { folderId: root.id }, null, rest.slice(1), here);
    }
    const space = (await this.topFolders(userId)).find((s) => nameKey(s.name) === nameKey(top))?.space;
    if (!space) return this.free([top, ...rest], here, null);
    if (!rest.length) return { kind: 'space', space, names: here };
    return this.walk(userId, { spaceId: space.id }, space, rest, here);
  }

  private free(rest: string[], names: string[], into: Folder | null): Place {
    if (rest.length > 1) return { kind: 'free', name: rest.at(-1)!, into: null, names };
    return { kind: 'free', name: rest[0]!, into, names };
  }

  private async walk(userId: string, at: { spaceId: string } | { folderId: string }, space: Space | null, rest: string[], names: string[]): Promise<Place> {
    const id = await this.files.findByNames(at, rest);
    if (id) return { kind: 'item', item: await this.files.get(userId, id), space, top: false, names };
    const above = await this.files.findByNames(at, rest.slice(0, -1));
    const missing = rest.length > 1 || 'folderId' in at ? above === null : false;
    const folder = above ? await this.files.get(userId, above) : null;
    if (missing || folder?.kind === 'file') return { kind: 'free', name: rest.at(-1)!, into: null, names };
    return { kind: 'free', name: rest.at(-1)!, into: { space, parentId: above }, names };
  }

  /** Personal files and workspaces. */
  private async topFolders(userId: string): Promise<Array<{ name: string; space: Space }>> {
    const [personal, others] = [[] as Space[], [] as Space[]];
    for (const s of await this.spaces.list(userId)) (s.kind === 'personal' ? personal : others).push(s);
    const named = this.apart(others.map((space) => ({ id: space.id, name: this.asName(space.name), isFile: false, space })), [MINE, SHARED]);
    return [...personal.map((space) => ({ name: MINE, space })), ...named];
  }

  private async sharedItems(userId: string): Promise<Array<{ name: string; id: string }>> {
    // Shared with the person, and with a workspace of theirs: once
    const items = new Map((await this.shares.list(userId, 'with-me')).map((s) => [s.item.id, s.item]));
    return this.apart([...items.values()].map((i) => ({ id: i.id, name: i.name, isFile: i.kind === 'file' })), []);
  }

  /** Names of workspaces may hold signs that a name of a folder cannot. */
  private asName(name: string): string {
    const plain = name.replace(/[/\\]/g, '-').normalize('NFC');
    return /^\.{1,2}$/.test(plain) ? '-' : plain;
  }

  /**
   * What has the same name gets a piece of its ID, all of them. Anybody can share something or make a workspace: if one
   * of them kept the bare name, a program could suddenly write into, or delete from, the place of somebody else.
   */
  private apart<T extends { id: string; name: string; isFile: boolean }>(all: T[], taken: string[]): T[] {
    const count = new Map<string, number>();
    for (const { name } of all) count.set(nameKey(name), (count.get(nameKey(name)) ?? 0) + 1);
    const used = new Set(taken.map(nameKey));
    const free = (name: string) => !used.has(nameKey(name)) && used.add(nameKey(name));
    const double = all.filter((t) => count.get(nameKey(t.name))! > 1 || !free(t.name)).sort((a, b) => (a.id < b.id ? -1 : 1));
    const names = new Map<string, string>();
    for (const { id, name, isFile } of double) {
      const dot = isFile ? name.lastIndexOf('.') : -1;
      const [stem, end] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
      for (let n = 4; ; n += 4) {
        const next = `${stem} (${id.replace(/-/g, '').slice(0, n)})${end}`;
        if (!free(next)) continue;
        names.set(id, next);
        break;
      }
    }
    return all.map((t) => ({ ...t, name: names.get(t.id) ?? t.name }));
  }

  /** The conditions of the header `If`: one of the lists has to hold as a whole. */
  private async mustHold(userId: string, place: Place, lists: ReturnType<typeof parseIf>): Promise<void> {
    for (const list of lists) {
      const at = list.address === null ? place : await this.find(userId, this.pathOf(list.address)).catch(() => null);
      const item = at?.kind === 'item' ? at.item : null;
      const lock = item && (await this.locks.of([item.id])).get(item.id);
      if (list.conditions.every((c) => c.not !== (c.token !== undefined ? Boolean(lock) && c.token === TOKEN + lock!.token : item?.kind === 'file' && c.etag === etagOf(item)))) return;
    }
    fail(HttpStatus.PRECONDITION_FAILED, 'CONDITION_FAILED', 'This was changed or unlocked in the meantime.');
  }

  /** The other conditions of HTTP. For reading, the content answers `If-None-Match` itself. */
  private mustMatch(req: Request, place: Place): void {
    const { 'if-match': match, 'if-none-match': none, 'if-unmodified-since': since } = req.headers;
    const etag = place.kind === 'item' && place.item.kind === 'file' ? etagOf(place.item) : null;
    const listed = (header: string) => (header.trim() === '*' ? place.kind !== 'free' : header.split(',').some((e) => e.trim() === etag));
    const reads = req.method === 'GET' || req.method === 'HEAD' || req.method === 'PROPFIND';
    const newer = match === undefined && since !== undefined && place.kind === 'item' && Math.floor(Date.parse(place.item.modifiedAt) / 1000) * 1000 > Date.parse(since);
    if ((match !== undefined && !listed(match)) || (none !== undefined && !reads && listed(none)) || newer) {
      fail(HttpStatus.PRECONDITION_FAILED, 'CONDITION_FAILED', 'This was changed in the meantime.');
    }
  }

  /** The state that the program has named: nothing newer may be replaced, moved or deleted. */
  private seen(req: Request, item: FileItem): string | undefined {
    return (req.headers['if-match'] ?? req.headers['if-unmodified-since']) !== undefined && item.kind === 'file' ? (item.versionId ?? undefined) : undefined;
  }

  private pathOf(address: string): string[] {
    return this.namesOf(URL.canParse(address) ? new URL(address).pathname : address);
  }

  private file(place: Place): FileItem {
    if (place.kind === 'free') notFound();
    return place.kind === 'item' && place.item.kind === 'file' ? place.item : fail(HttpStatus.METHOD_NOT_ALLOWED, 'NOT_A_FILE', 'This is a folder.');
  }

  // ── Reading ──

  private async get(req: Request, res: Response, userId: string, place: Place): Promise<void> {
    if (isFolder(place)) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return void res.end('This address is for programs that open folders over WebDAV, such as Windows Explorer or Finder.\n');
    }
    const item = this.file(place);
    res.setHeader('Last-Modified', new Date(item.modifiedAt).toUTCString());
    await sendContent(req, res, await this.files.openContent(userId, item.id));
  }

  private async propfind(req: Request, res: Response, userId: string, place: Place): Promise<void> {
    if (place.kind === 'free') notFound();
    const depth = String(req.headers.depth ?? 'infinity').toLowerCase();
    if (depth !== '0' && depth !== '1') {
      return this.xml(res, 403, '<d:error xmlns:d="DAV:"><d:propfind-finite-depth/></d:error>');
    }
    const body = await readXml(req);
    if (body && (body.ns !== DAV || body.name !== 'propfind')) fail(HttpStatus.BAD_REQUEST, 'BAD_XML', 'This is no question for properties.');
    const wanted = child(body ?? undefined, 'prop')?.children ?? null;
    mustBeShort(wanted ?? []);
    const namesOnly = Boolean(child(body ?? undefined, 'propname'));
    const all = [place, ...(depth === '1' ? await this.inside(userId, place) : [])];
    const locks = await this.locks.of(all.flatMap((p) => (p.kind === 'item' && p.item.kind === 'file' ? [p.item.id] : [])));
    const answer = (p: Place) => {
      const has = this.properties(p, p.kind === 'item' ? locks.get(p.item.id) : undefined);
      const href = p.kind === 'base' ? '/dav/' : encode(p.names, isFolder(p));
      if (namesOnly) return response(href, propstat(200, [...has.keys()].map((name) => tag(DAV, name)).join('')));
      const asked = wanted ?? [...has.keys()].filter((name) => !name.startsWith('quota-')).map((name) => ({ ns: DAV, name }));
      const [found, missing] = [[] as string[], [] as string[]];
      for (const { ns, name } of asked) {
        const value = ns === DAV ? has.get(name) : undefined;
        if (value === undefined) missing.push(tag(ns, name));
        else found.push(tag(DAV, name, value));
      }
      return response(href, propstat(200, found.join('')) + propstat(404, missing.join('')) || propstat(200, ' '));
    };
    // Piece by piece, as fast as it is read: a large folder does not have to fit into memory as one text
    const parts = function* () {
      yield document('<d:multistatus xmlns:d="DAV:">');
      for (const p of all) yield answer(p);
      yield '</d:multistatus>';
    };
    res.status(207).setHeader('Content-Type', 'application/xml; charset=utf-8');
    await pipeline(Readable.from(parts()), res).catch(() => res.destroy());
  }

  private async inside(userId: string, place: Place): Promise<Place[]> {
    if (place.kind === 'base') return [{ kind: 'root', names: [] }];
    if (place.kind === 'root') {
      const spaces = (await this.topFolders(userId)).map(({ name, space }): Place => ({ kind: 'space', space, names: [name] }));
      return [...spaces, { kind: 'shared', names: [SHARED] }];
    }
    if (place.kind === 'shared') {
      const found: Place[] = [];
      for (const { id, name } of await this.sharedItems(userId)) {
        const item = await this.files.get(userId, id).catch(() => null); // Ended at this moment
        if (item) found.push({ kind: 'item', item, space: null, top: true, names: [SHARED, name] });
      }
      return found;
    }
    if (!isFolder(place) || place.kind === 'free') return [];
    const [spaceId, folderId, space] = place.kind === 'space' ? [place.space.id, null, place.space] : [null, place.item.id, place.space];
    return (await this.files.list(userId, spaceId, folderId)).items.map((item) => ({ kind: 'item', item, space, top: false, names: [...place.names, item.name] }));
  }

  /** Name and value, which is XML. */
  private properties(place: Place, lock: HeldLock | undefined): Map<string, string> {
    const has = new Map<string, string>();
    has.set('resourcetype', isFolder(place) ? '<d:collection/>' : '');
    has.set('displayname', escapeXml(place.names.at(-1) ?? '6DAiNAS Cloud'));
    if (place.kind === 'item') {
      const { item } = place;
      has.set('creationdate', item.createdAt.replace(/\.\d+Z$/, 'Z'));
      has.set('getlastmodified', new Date(item.modifiedAt).toUTCString());
      if (item.kind === 'file') {
        has.set('getcontentlength', String(item.size));
        has.set('getcontenttype', escapeXml(item.mimeType ?? 'application/octet-stream'));
        has.set('getetag', escapeXml(etagOf(item)));
        has.set('supportedlock', '<d:lockentry><d:lockscope><d:exclusive/></d:lockscope><d:locktype><d:write/></d:locktype></d:lockentry>');
        has.set('lockdiscovery', lock ? this.activeLock(lock, encode(place.names, false)) : '');
      }
    }
    const space = place.kind === 'space' || place.kind === 'item' ? place.space : null;
    if (space && isFolder(place)) {
      has.set('quota-used-bytes', String(space.usedBytes));
      if (space.quotaBytes !== null) has.set('quota-available-bytes', String(Math.max(0, space.quotaBytes - space.usedBytes)));
    }
    return has;
  }

  /** The token only for the program that holds it: with it somebody else could write. */
  private activeLock(lock: HeldLock, href: string): string {
    const left = Math.max(0, Math.ceil((Date.parse(lock.until) - Date.now()) / 1000));
    return (
      '<d:activelock><d:locktype><d:write/></d:locktype><d:lockscope><d:exclusive/></d:lockscope><d:depth>0</d:depth>' +
      `<d:owner>${lock.owner ?? escapeXml(lock.by.displayName)}</d:owner><d:timeout>Second-${left}</d:timeout>` +
      `${lock.mine ? `<d:locktoken><d:href>${TOKEN}${lock.token}</d:href></d:locktoken>` : ''}<d:lockroot><d:href>${escapeXml(href)}</d:href></d:lockroot></d:activelock>`
    );
  }

  // ── Changing ──

  /** Properties of programs are not kept, and nothing says that they were. Only the times that Explorer sets are taken. */
  private async proppatch(req: Request, res: Response, userId: string, place: Place): Promise<void> {
    if (place.kind === 'free') notFound();
    const body = await readXml(req);
    if (!body || body.ns !== DAV || body.name !== 'propertyupdate') fail(HttpStatus.BAD_REQUEST, 'BAD_XML', 'This is no change of properties.');
    const changes = body.children.filter((c) => c.ns === DAV && ['set', 'remove'].includes(c.name)).flatMap((c) => (child(c, 'prop')?.children ?? []).map((p) => ({ ...p, set: c.name === 'set' })));
    mustBeShort(changes);
    const known = (p: Element & { set: boolean }) => p.set && p.ns === WINDOWS && WINDOWS_TIMES.includes(p.name);
    const bad = changes.filter((p) => !known(p));
    const names = (some: Element[]) => some.map((p) => tag(p.ns, p.name)).join('');
    if (!bad.length && place.kind === 'item' && place.item.kind === 'file') {
      const time = new Date(changes.find((p) => p.name === 'Win32LastModifiedTime')?.text ?? NaN);
      if (time.getTime() >= Date.UTC(1601, 0, 1) && time.getTime() < Date.UTC(9999, 0, 1)) await this.files.setModified(userId, place.item.id, time);
    }
    const inside = bad.length ? propstat(403, names(bad)) + propstat(424, names(changes.filter(known))) : propstat(200, names(changes) || ' ');
    this.xml(res, 207, `<d:multistatus xmlns:d="DAV:">${response(place.kind === 'base' ? '/dav/' : encode(place.names, isFolder(place)), inside)}</d:multistatus>`);
  }

  private folderFor(place: Place): Folder {
    if (place.kind !== 'free') return fail(HttpStatus.METHOD_NOT_ALLOWED, 'NAME_IN_USE', 'Something with this name is here already.');
    if (place.into) return place.into;
    // Workspaces are made in the browser, and shares by others
    return fail(HttpStatus.CONFLICT, 'NO_SUCH_FOLDER', place.names.length > 2 ? 'The folder does not exist.' : 'Nothing can be put here. Open one of the folders first.');
  }

  private async put(req: Request, res: Response, userId: string, place: Place): Promise<void> {
    if (isFolder(place)) fail(HttpStatus.METHOD_NOT_ALLOWED, 'NOT_A_FILE', 'This is a folder.');
    if (req.headers['content-range']) fail(HttpStatus.BAD_REQUEST, 'NO_PARTS', 'A file has to be sent as a whole.');
    const old = place.kind === 'item' ? place.item : null;
    const strict = ['if-match', 'if-none-match', 'if-unmodified-since'].some((h) => req.headers[h] !== undefined);
    const { item } = await this.write(userId, place, req, this.lengthOf(req), strict);
    res.setHeader('ETag', etagOf(item));
    res.status(old ? 204 : 201).end();
  }

  private lengthOf(req: Request): number {
    // Finder does not say it where everybody else does
    const said = req.headers['content-length'] ?? req.headers['x-expected-entity-length'];
    if (typeof said === 'string' && /^\d{1,15}$/.test(said)) return Number(said);
    if (said === undefined && req.headers['transfer-encoding'] === undefined) return 0;
    return fail(HttpStatus.LENGTH_REQUIRED, 'LENGTH_REQUIRED', 'Say how long the file is before sending it.');
  }

  /**
   * Older content stays among the versions. `strict`: the program named the state it knows, so nothing newer is replaced.
   * Otherwise the last one wins, as these programs expect it.
   */
  private async write(userId: string, place: Place, body: Request, size: number, strict: boolean): Promise<{ item: FileItem }> {
    const old = place.kind === 'item' ? place.item : null;
    const start = old
      ? { fileId: old.id, parentId: null, name: old.name, size, replaces: old.versionId }
      : (({ space, parentId }) => ({ parentId, name: (place as { name: string }).name, size, ...(space ? { spaceId: space.id } : {}) }))(this.folderFor(place));
    const again = async () => {
      if (!(await this.passwords.stillWorks(holder.getStore()!.app!))) fail(HttpStatus.UNAUTHORIZED, 'APP_PASSWORD_REQUIRED', 'This app password was removed.');
    };
    const item = await this.files.receive(userId, start, body, again, (err) => {
      const said = err instanceof HttpException ? (err.getResponse() as { code?: string; details?: { existing?: FileItem } }) : {};
      const now = said.details?.existing;
      if (strict || now?.kind !== 'file' || !now.versionId || !['NAME_TAKEN', 'VERSION_CONFLICT'].includes(said.code ?? '')) throw err;
      return now.versionId;
    });
    return { item };
  }

  private async mkcol(req: Request, res: Response, userId: string, place: Place): Promise<void> {
    const { space, parentId } = this.folderFor(place);
    if (await readXml(req).catch(() => true)) fail(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'NO_BODY', 'A new folder needs no content.');
    await this.files.createFolder(userId, { parentId, name: (place as { name: string }).name, ...(space ? { spaceId: space.id } : {}) }).catch((err: unknown) => {
      if (err instanceof HttpException && (err.getResponse() as { code?: string }).code === 'NAME_TAKEN') this.notAllowed(res); // A moment ago
      throw err;
    });
    res.status(201).end();
  }

  /** Something that can be moved and deleted, and not one of the folders that this service adds. */
  private movable(place: Place): Place & { kind: 'item' } {
    if (place.kind === 'free') notFound();
    if (place.kind !== 'item') fail(HttpStatus.FORBIDDEN, 'FIXED_FOLDER', 'This folder cannot be moved or deleted here.');
    return place;
  }

  private async remove(req: Request, res: Response, userId: string, place: Place): Promise<void> {
    const { item } = this.movable(place);
    await this.files.trash(userId, item.id, this.seen(req, item));
    res.status(204).end();
  }

  private async transfer(req: Request, res: Response, userId: string, place: Place): Promise<void> {
    const source = this.movable(place);
    const target = await this.find(userId, this.destination(req));
    const moving = req.method === 'MOVE';
    const same = target.kind === 'item' && target.item.id === source.item.id;
    if (same && (!moving || encode(target.names, false) === encode(source.names, false))) fail(HttpStatus.FORBIDDEN, 'SAME_PLACE', 'It is there already.');
    if (target.kind !== 'item' && target.kind !== 'free') fail(HttpStatus.FORBIDDEN, 'FIXED_FOLDER', 'This folder cannot be replaced.');
    const ontoFile = target.kind === 'item' && target.item.kind === 'file' && source.item.kind === 'file' && !same;
    if (target.kind === 'item' && target.top && !ontoFile) fail(HttpStatus.FORBIDDEN, 'SHARED_ITEM', 'Only whoever shared this can replace it.');
    const replaced = target.kind === 'item' && !same ? target.item : null;
    if (replaced && String(req.headers.overwrite ?? 'T').toUpperCase() === 'F') fail(HttpStatus.PRECONDITION_FAILED, 'NAME_IN_USE', 'Something with this name is there already.');
    const into: Folder = target.kind === 'free' ? this.folderFor(target) : { space: target.space, parentId: target.item.parentId };
    const name = target.names.at(-1)!;
    const where = { parentId: into.parentId, ...(into.space && into.parentId === null ? { spaceId: into.space.id } : {}) };
    if (replaced && ontoFile && (!moving || Boolean(source.space) === Boolean(target.kind === 'item' && target.space))) {
      if (await this.files.putOnto(userId, source.item.id, replaced.id, moving, this.seen(req, source.item))) return void res.status(204).end();
    }
    const settle = replaced ? { replace: replaced.id } : ('ask' as const);
    if (moving) {
      // One belongs to somebody else. What a shared folder gets or loses this way has to be copied.
      if (Boolean(source.space) !== Boolean(into.space)) fail(HttpStatus.FORBIDDEN, 'LEAVES_SHARE', 'Nothing can be moved into or out of a shared folder. Copy it instead.');
      const expected = this.seen(req, source.item);
      const moved = await this.files.update(userId, source.item.id, { name, ...(into.space || into.parentId !== source.item.parentId ? where : {}), ...(expected ? { expected: { versionId: expected } } : {}) }, settle);
      // A lock belongs to an address, and nothing is locked at the new one
      const lock = moved.kind === 'file' ? (await this.locks.of([moved.id])).get(moved.id) : undefined;
      if (lock?.mine) await this.locks.release(moved.id, lock.token);
    } else if (source.item.kind === 'folder' && String(req.headers.depth ?? '') === '0') {
      await this.files.createFolder(userId, { ...where, name }, replaced ? { replace: replaced.id, for: source.item.id } : undefined);
    } else {
      await this.files.copy(userId, source.item.id, { ...where, name }, settle);
    }
    res.status(replaced ? 204 : 201).end();
  }

  private destination(req: Request): string[] {
    const said = req.headers.destination;
    if (typeof said !== 'string' || !said) fail(HttpStatus.BAD_REQUEST, 'NO_DESTINATION', 'Say where to.');
    if (URL.canParse(said)) {
      const { host, pathname } = new URL(said);
      if (host !== req.headers.host && host !== new URL(this.config.webOrigin).host) fail(HttpStatus.BAD_GATEWAY, 'OTHER_SERVER', 'Nothing can be sent to another server from here.');
      return this.namesOf(pathname);
    }
    return this.namesOf(said);
  }

  private async lock(req: Request, res: Response, userId: string, place: Place): Promise<void> {
    const body = await readXml(req);
    const seconds = parseTimeout(req.headers.timeout as string | undefined, MOST_LOCK_MINUTES * 60);
    let lock: HeldLock;
    let created = false;
    if (!body) {
      // Without a body: to renew
      const { id } = this.file(place);
      const [token] = holder.getStore()!.tokens!;
      lock = token ? await this.locks.lock(userId, id, seconds, { renew: token }) : fail(HttpStatus.BAD_REQUEST, 'NO_TOKEN', 'Say which lock to renew.');
    } else {
      if (body.ns !== DAV || body.name !== 'lockinfo' || !child(child(body, 'locktype'), 'write')) fail(HttpStatus.BAD_REQUEST, 'BAD_XML', 'This is no question for a lock.');
      if (!child(child(body, 'lockscope'), 'exclusive')) fail(HttpStatus.CONFLICT, 'ONLY_EXCLUSIVE', 'A file can be locked by one program only.');
      if (isFolder(place)) fail(HttpStatus.FORBIDDEN, 'NOT_A_FILE', 'Only files can be locked, not folders.');
      const owner = child(body, 'owner');
      const link = child(owner, 'href')?.text.trim();
      const about = escapeXml((link ?? owner?.text ?? '').trim().slice(0, 300));
      let id: string;
      if (place.kind === 'item') id = place.item.id;
      else {
        // The name is taken by an empty file until the program sends the content
        id = (await this.write(userId, place, req, 0, true)).item.id;
        created = true;
      }
      lock = await this.locks.lock(userId, id, seconds, { owner: link === undefined ? about || null : `<d:href>${about}</d:href>` });
      res.setHeader('Lock-Token', `<${TOKEN}${lock.token}>`);
    }
    this.xml(res, created ? 201 : 200, `<d:prop xmlns:d="DAV:"><d:lockdiscovery>${this.activeLock(lock, encode(place.names, false))}</d:lockdiscovery></d:prop>`);
  }

  private async unlock(req: Request, res: Response, _userId: string, place: Place): Promise<void> {
    const { id } = this.file(place);
    const token = /^\s*<opaquelocktoken:([0-9a-f-]{36})>\s*$/i.exec(String(req.headers['lock-token'] ?? ''))?.[1];
    if (!token) fail(HttpStatus.BAD_REQUEST, 'NO_TOKEN', 'Say which lock has ended.');
    const lock = (await this.locks.of([id])).get(id);
    if (lock && !lock.mine) fail(HttpStatus.FORBIDDEN, 'NOT_YOUR_LOCK', 'Another program or person holds this lock.');
    if (!(await this.locks.release(id, token.toLowerCase()))) fail(HttpStatus.CONFLICT, 'LOCK_GONE', 'This lock does not exist any more.');
    res.status(204).end();
  }
}

import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { OutgoingRequestError, type OutgoingPolicy, SafeClient, type StreamResponse } from '@dainas/safe-http';
import { BackupDiskError } from './format';
import type { Place } from './place';

export interface S3Settings {
  /** Address of the service, without the bucket. */
  url: string;
  bucket: string;
  /** In front of every name. */
  folder?: string;
  region?: string;
  keyId: string;
  secret: string;
}

const MB = 1024 * 1024;
/** Copies give no sign of life. So they are not too large. */
const COPY_AT_ONCE = 512 * MB;
const MOST_PARTS = 10_000;
const TRIES = 6;
/** While content is on its way: about 20 minutes, longer than a router needs to start again. */
const PATIENT = 25;
/** For work that the storage does in silence. */
const SILENT = 5 * 60_000;
/** For answers that are not content. */
const MOST_TEXT = 8 * MB;
const MOST_PAGES = 100_000;

const hash = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string) => crypto.createHmac('sha256', key).update(data).digest();
/** As S3 wants it: everything except letters, digits and - . _ ~ */
const encode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

const address = (url: string) => (/^https?:\/\//i.test(url) ? url : `https://${url}`);

function mistakeIn(s: S3Settings, folder: string): string | null {
  for (const [name, value] of [['BACKUP_S3_URL', s.url], ['BACKUP_S3_BUCKET', s.bucket], ['BACKUP_S3_KEY_ID', s.keyId], ['BACKUP_S3_SECRET', s.secret]] as const) {
    if (!value) return `${name} is missing.`;
  }
  const url = URL.canParse(address(s.url)) ? new URL(address(s.url)) : null;
  if (!url) return 'BACKUP_S3_URL is not an address.';
  if (url.pathname !== '/' || url.search || url.username || url.password) return 'BACKUP_S3_URL is only the address of the service. The bucket has its own line.';
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/i.test(s.bucket)) return 'BACKUP_S3_BUCKET is not the name of a bucket.';
  for (const [name, value] of [['BACKUP_S3_KEY_ID', s.keyId], ['BACKUP_S3_REGION', s.region ?? '']] as const) {
    if (!/^[\x21-\x7e]*$/.test(value)) return `${name} has a character that does not belong there, perhaps from copying.`;
  }
  if (folder && folder.split('/').some((p) => !/^[\w.-]+$/.test(p) || p === '.' || p === '..')) return 'BACKUP_S3_FOLDER may have letters, digits and - _ . only.';
  return null;
}

/** AWS Signature Version 4, for one request. The body is part of it, so the service notices when something was changed on the way. */
export function sign(
  s: Pick<S3Settings, 'keyId' | 'secret'> & { region: string },
  r: { method: string; host: string; path: string; query: Record<string, string>; headers: Record<string, string>; body?: Buffer },
  now = new Date()
): { query: string; headers: Record<string, string> } {
  const time = `${now.toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
  const day = time.slice(0, 8);
  const body = hash(r.body ?? '');
  const headers: Record<string, string> = { ...r.headers, host: r.host, 'x-amz-content-sha256': body, 'x-amz-date': time };
  const names = Object.keys(headers).sort();
  const query = Object.keys(r.query).sort().map((k) => `${encode(k)}=${encode(r.query[k]!)}`).join('&');
  const request = [r.method, r.path, query, ...names.map((n) => `${n}:${headers[n]!.trim()}`), '', names.join(';'), body].join('\n');
  const scope = `${day}/${s.region}/s3/aws4_request`;
  const key = [s.region, 's3', 'aws4_request'].reduce<Buffer>((k, part) => hmac(k, part), hmac(`AWS4${s.secret}`, day));
  const signature = hmac(key, ['AWS4-HMAC-SHA256', time, scope, hash(request)].join('\n')).toString('hex');
  return { query, headers: { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${s.keyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` } };
}

/** The little XML that S3 speaks. */
const plain = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/gi, (_all, hex?: string, dec?: string, name?: string) =>
    hex || dec ? String.fromCodePoint(Math.min(0x10ffff, hex ? parseInt(hex, 16) : Number(dec))) : { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[name!.toLowerCase()]!
  );
/** Without patterns: a strange answer could keep those busy for minutes. */
function all(xml: string, tag: string): string[] {
  const found: string[] = [];
  for (let at = xml.indexOf(`<${tag}>`); at >= 0; at = xml.indexOf(`<${tag}>`, at)) {
    const end = xml.indexOf(`</${tag}>`, at);
    if (end < 0) break;
    found.push(xml.slice(at + tag.length + 2, end));
    at = end;
  }
  return found;
}
const one = (xml: string, tag: string) => {
  const [found] = all(xml, tag);
  return found === undefined ? null : plain(found);
};

const notThere = (name: string) => Object.assign(new Error(`${name} is not there.`), { code: 'ENOENT' });
/** Worth another try: nothing was wrong with what we asked. */
class Later extends Error {}

/** Another computer that speaks S3. Trouble on the way is never taken for something that is missing or damaged. */
export class S3Place implements Place {
  readonly kind = 's3';
  readonly label: string;
  tick: () => void = () => undefined;
  /** Smaller in tests. */
  partSize = 16 * MB;
  copyAtOnce = COPY_AT_ONCE;
  wait = (attempt: number) => new Promise<void>((done) => setTimeout(done, Math.min(60_000, 1000 * 2 ** (attempt - 1))));
  private readonly client: SafeClient;
  private readonly base: URL;
  private readonly prefix: string;
  /** In the settings. Said when something is wanted, so that the worker can start and tell it on the page. */
  private readonly mistake: string | null;

  constructor(
    private readonly s: S3Settings,
    policy: OutgoingPolicy
  ) {
    const folder = (s.folder ?? '').replace(/^\/+|\/+$/g, '');
    this.mistake = mistakeIn(s, folder);
    this.base = new URL(this.mistake ? 'https://nowhere.invalid' : address(s.url));
    this.prefix = folder ? `${folder}/` : '';
    this.label = `${s.bucket}${folder ? `/${folder}` : ''}${this.mistake ? '' : `, ${this.base.host}`}`;
    this.client = new SafeClient({ timeoutMs: 60_000, ...policy });
  }

  // ── One request ──

  private async once(method: 'GET' | 'PUT' | 'POST' | 'DELETE' | 'HEAD', key: string, query: Record<string, string>, headers: Record<string, string>, body?: Buffer, timeoutMs?: number): Promise<StreamResponse> {
    if (this.mistake) throw new BackupDiskError(`${this.mistake} Look into the file .env, see docs/INSTALL.md, Backup.`);
    const path = `/${encode(this.s.bucket)}${key ? `/${key.split('/').map(encode).join('/')}` : ''}`;
    // The checksum is in the signature. This one is for buckets with a lock
    const all = body?.length ? { ...headers, 'content-md5': crypto.createHash('md5').update(body).digest('base64') } : headers;
    const signed = sign({ ...this.s, region: this.s.region || 'us-east-1' }, { method, host: this.base.host, path, query, headers: all, body });
    const res = await this.client
      .send({ method, url: `${this.base.origin}${path}${signed.query ? `?${signed.query}` : ''}`, headers: signed.headers, body: body ?? (method === 'PUT' || method === 'POST' ? Buffer.alloc(0) : undefined), moved: () => this.tick(), timeoutMs })
      .catch((err: unknown) => {
        if (err instanceof OutgoingRequestError && (err.code === 'TIMEOUT' || err.code === 'NETWORK_ERROR')) throw new Later(err.message);
        throw new BackupDiskError(err instanceof Error ? `The S3 storage cannot be used. ${err.message}` : 'The S3 storage cannot be used.');
      });
    if (res.status < 300) return res;
    throw this.trouble(res.status, await this.text(res), key);
  }

  private async text(res: StreamResponse): Promise<string> {
    const parts: Buffer[] = [];
    let length = 0;
    const until = Date.now() + SILENT;
    try {
      for await (const chunk of res.body) {
        parts.push(chunk as Buffer);
        length += (chunk as Buffer).length;
        if (length > MOST_TEXT || Date.now() > until) throw new BackupDiskError('The S3 storage gave an answer that does not end.');
      }
    } catch (err) {
      if (err instanceof BackupDiskError) throw err;
      throw new Later('the connection broke');
    }
    if (!res.body.complete) throw new Later('the connection broke');
    return Buffer.concat(parts).toString('utf8');
  }

  private trouble(status: number, xml: string, key: string): Error {
    // Their text could repeat what we sent. The code is enough
    const code = (one(xml, 'Code') ?? '').replace(/[^A-Za-z0-9]/g, '').slice(0, 60);
    const said = `The S3 storage says: ${[status, code].filter(Boolean).join(' ')}.`;
    if (code === 'NoSuchBucket') return new BackupDiskError(`The S3 storage has no bucket "${this.s.bucket}". Make it there first.`);
    if (code === 'NoSuchKey' && !key) return new BackupDiskError('The S3 storage does not know this bucket. BACKUP_S3_URL is only the address of the service, without the bucket.');
    if (status === 404 && code === 'NoSuchKey') return notThere(key);
    if (code === 'NoSuchUpload') return new BackupDiskError(said);
    // Not the words of S3: it may come from something in between
    if (status === 404) return new Later(said);
    if (code === 'RequestTimeTooSkewed') return new BackupDiskError('The clock of this server is wrong, so the S3 storage refuses it.');
    if (code === 'QuotaExceeded' || status === 507 || code === 'XMinioStorageFull') return Object.assign(new BackupDiskError('The S3 storage is full.'), { code: 'ENOSPC' });
    if (status >= 500 || status === 429 || status === 408 || code === 'RequestTimeout' || code === 'SlowDown') return new Later(said);
    if (status === 403 || status === 401) return new BackupDiskError(`${said} Are key, secret, region and the rights of the key correct?`);
    if (status < 400) return new BackupDiskError(`${said} The address or the region is not the right one for this bucket.`);
    return new BackupDiskError(said);
  }

  /** Patient: a server for backups may be restarted. */
  private async again<T>(work: () => Promise<T>, tries = TRIES): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await work();
      } catch (err) {
        if (!(err instanceof Later)) throw err;
        if (attempt >= tries) throw new BackupDiskError(`The S3 storage cannot be reached: ${err.message.replace(/\.$/, '')}. No backup was removed.`);
        await this.wait(attempt);
        this.tick();
      }
    }
  }

  private ask(method: 'GET' | 'PUT' | 'POST' | 'DELETE', key: string, query: Record<string, string> = {}, headers: Record<string, string> = {}, body?: Buffer, wanted?: string): Promise<{ text: string; etag: string }> {
    return this.again(async () => {
      const res = await this.once(method, key, query, headers, body, wanted ? SILENT : undefined);
      const text = await this.text(res);
      // Copies and joined parts can fail after a good beginning
      if (wanted && !text.includes(`<${wanted}`)) throw new Later(`it says ${(one(text, 'Code') ?? 'Error').replace(/[^A-Za-z0-9]/g, '').slice(0, 60)}`);
      return { text, etag: res.headers.etag ?? one(text, 'ETag') ?? '' };
    }, body?.length && !wanted ? PATIENT : TRIES);
  }

  // ── What a place can do ──

  async check(): Promise<void> {
    // Reading and deleting too, or the first clean-up would find out
    const name = `${this.prefix}6dainas-test-${crypto.randomBytes(6).toString('hex')}`;
    await this.ask('PUT', name, {}, {}, Buffer.from('test'));
    const { text } = await this.ask('GET', name);
    await this.ask('DELETE', name);
    if (text !== 'test' || (await this.pages(name, '')).keys.length) throw new BackupDiskError('The S3 storage did not keep or delete a small test file correctly.');
  }

  private async pages(prefix: string, delimiter: string): Promise<{ keys: Array<{ key: string; size: number }>; folders: string[] }> {
    const keys: Array<{ key: string; size: number }> = [];
    const folders: string[] = [];
    let token: string | null = null;
    for (let n = 0; n < MOST_PAGES; n += 1) {
      const query: Record<string, string> = { 'list-type': '2', prefix, ...(delimiter ? { delimiter } : {}), ...(token ? { 'continuation-token': token } : {}) };
      const { text } = await this.ask('GET', '', query);
      const more = one(text, 'IsTruncated');
      // Something else that answered with 200 must not look like an empty storage
      if (!/<ListBucketResult[\s>]/.test(text) || more === null) throw new BackupDiskError('This address does not answer like S3 storage.');
      for (const c of all(text, 'Contents')) {
        const [key, size] = [one(c, 'Key'), Number(one(c, 'Size'))];
        if (key?.startsWith(prefix) && Number.isSafeInteger(size)) keys.push({ key, size });
      }
      for (const c of all(text, 'CommonPrefixes')) folders.push(one(c, 'Prefix') ?? '');
      if (more !== 'true') return { keys, folders };
      const next = one(text, 'NextContinuationToken');
      if (!next || next === token) throw new BackupDiskError('The S3 storage did not give its whole list.');
      token = next;
    }
    throw new BackupDiskError('The list of the S3 storage does not end.');
  }

  private under(folder: string): string {
    return `${this.prefix}${folder}${folder ? '/' : ''}`;
  }

  async list(folder: string): Promise<string[]> {
    const prefix = this.under(folder);
    const { keys, folders } = await this.pages(prefix, '/');
    return [...folders.map((f) => f.slice(prefix.length, -1)), ...keys.map((k) => k.key.slice(prefix.length))].filter(Boolean);
  }

  async exists(folder: string): Promise<boolean> {
    return (await this.list(folder)).length > 0;
  }

  makeFolder(): Promise<void> {
    return Promise.resolve(); // There are only names
  }

  async size(file: string): Promise<number | null> {
    const { keys } = await this.pages(this.prefix + file, '');
    return keys.find((k) => k.key === this.prefix + file)?.size ?? null;
  }

  async sizes(folder: string): Promise<Map<string, number>> {
    const { keys } = await this.pages(this.under(folder), '');
    // A piece of a text keeps the whole text in memory. These are copies
    return new Map(keys.map((k) => [Buffer.from(k.key.slice(k.key.lastIndexOf('/') + 1)).toString('utf8'), k.size]));
  }

  read(file: string): Readable {
    return Readable.from(this.bytes(this.prefix + file));
  }

  /** A broken line goes on where it broke, if it is still the same file. */
  private async *bytes(key: string): AsyncGenerator<Buffer> {
    let at = 0;
    let attempt = 1;
    let etag = '';
    let total = -1;
    for (;;) {
      let body: StreamResponse['body'] | null = null;
      try {
        const res = await this.once('GET', key, {}, at ? { range: `bytes=${at}-`, ...(etag ? { 'if-match': etag } : {}) } : {});
        body = res.body;
        if (at && !(res.headers['content-range'] ?? '').startsWith(`bytes ${at}-`)) throw new BackupDiskError('The S3 storage did not go on where it was asked to.');
        if (!at) {
          etag = res.headers.etag ?? '';
          total = Number(res.headers['content-length'] ?? -1);
        }
        const broken = (): never => {
          throw new Later('the connection broke');
        };
        const chunks = body[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
        for (;;) {
          const next = await chunks.next().catch(broken);
          if (next.done) break;
          at += next.value.length;
          attempt = 1;
          yield next.value;
        }
        if (!body.complete && at !== total) broken();
        return;
      } catch (err) {
        if (!(err instanceof Later)) throw err;
        if (at > 0 && at === total) return;
        if (attempt >= PATIENT) throw new BackupDiskError(`The S3 storage cannot be reached: ${err.message.replace(/\.$/, '')}.`);
        await this.wait(attempt);
        attempt += 1;
        this.tick();
      } finally {
        body?.destroy();
      }
    }
  }

  async write(file: string, source: AsyncIterable<Buffer>, size = 0): Promise<void> {
    const key = this.prefix + file;
    // All parts the same size, because some services insist on it
    const part = size < this.partSize * MOST_PARTS ? this.partSize : Math.ceil(size / (MOST_PARTS - 1) / MB) * MB;
    let upload = '';
    const tags: string[] = [];
    let sent = 0;
    const send = async (data: Buffer) => {
      if (!upload) upload = one((await this.ask('POST', key, { uploads: '' })).text, 'UploadId') ?? '';
      if (!upload) throw new BackupDiskError('The S3 storage did not begin an upload in parts.');
      const { etag } = await this.ask('PUT', key, { partNumber: String(tags.length + 1), uploadId: upload }, {}, data);
      tags.push(etag);
    };
    try {
      let held: Buffer[] = [];
      let length = 0;
      for await (const chunk of source) {
        held.push(chunk);
        length += chunk.length;
        while (length > part) {
          const whole = Buffer.concat(held);
          await send(whole.subarray(0, part));
          sent += part;
          held = [whole.subarray(part)];
          length -= part;
        }
      }
      const rest = Buffer.concat(held);
      if (!upload) {
        await this.ask('PUT', key, {}, {}, rest);
        return;
      }
      await send(rest);
      await this.join(key, upload, tags, sent + rest.length);
    } catch (err) {
      await this.giveUp(key, upload);
      throw err;
    }
  }

  private async giveUp(key: string, upload: string): Promise<void> {
    if (upload) await this.once('DELETE', key, { uploadId: upload }, {}).then((r) => r.body.resume(), () => undefined);
  }

  private async join(key: string, upload: string, tags: string[], size: number): Promise<void> {
    const parts = tags.map((t, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${t.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</ETag></Part>`).join('');
    await this.ask('POST', key, { uploadId: upload }, {}, Buffer.from(`<CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${parts}</CompleteMultipartUpload>`), 'CompleteMultipartUploadResult').catch(async (err: unknown) => {
      // It may have worked, and only the answer was lost
      if ((await this.size(key.slice(this.prefix.length))) !== size) throw err;
    });
  }

  private async copy(from: string, to: string, size: number): Promise<void> {
    const source = { 'x-amz-copy-source': `/${encode(this.s.bucket)}/${from.split('/').map(encode).join('/')}` };
    if (size <= this.copyAtOnce) return void (await this.ask('PUT', to, {}, source, undefined, 'CopyObjectResult'));
    const upload = one((await this.ask('POST', to, { uploads: '' })).text, 'UploadId');
    if (!upload) throw new BackupDiskError('The S3 storage did not begin a copy in parts.');
    const step = Math.max(this.copyAtOnce, Math.ceil(size / MOST_PARTS));
    const tags: string[] = [];
    try {
      for (let at = 0; at < size; at += step) {
        const range = { ...source, 'x-amz-copy-source-range': `bytes=${at}-${Math.min(size, at + step) - 1}` };
        tags.push(one((await this.ask('PUT', to, { partNumber: String(tags.length + 1), uploadId: upload }, range, undefined, 'CopyPartResult')).text, 'ETag') ?? '');
      }
      await this.join(to, upload, tags, size);
    } catch (err) {
      await this.giveUp(to, upload);
      throw err;
    }
  }

  async rename(from: string, to: string): Promise<void> {
    const size = await this.size(from);
    if (size === null) throw notThere(from);
    await this.copy(this.prefix + from, this.prefix + to, size);
    await this.remove(from);
  }

  async remove(file: string): Promise<void> {
    await this.ask('DELETE', this.prefix + file).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err;
    });
  }

  settle(): Promise<void> {
    return Promise.resolve();
  }

  /** Parts of uploads that were interrupted. They are not in any list, but cost money. */
  async clearParts(folder: string): Promise<void> {
    const { text } = await this.ask('GET', '', { uploads: '', prefix: this.under(folder) });
    for (const u of all(text, 'Upload')) {
      const [key, id] = [one(u, 'Key'), one(u, 'UploadId')];
      if (key?.startsWith(this.under(folder)) && id) await this.ask('DELETE', key, { uploadId: id }).catch(() => undefined);
    }
  }

  close(): void {
    this.client.close();
  }
}

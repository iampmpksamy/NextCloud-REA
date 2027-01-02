import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const sha = (d: string | Buffer) => crypto.createHash('sha256').update(d).digest('hex');
const mac = (k: string | Buffer, d: string) => crypto.createHmac('sha256', k).update(d).digest();
const xml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/**
 * A little S3 in memory, written for these tests only. It checks every signature by itself, gives
 * lists in short pages, and can be told to behave badly.
 */
export class S3Server {
  readonly keyId = 'TESTKEY';
  readonly secret = 'a secret/with+signs';
  readonly bucket = 'backups';
  readonly files = new Map<string, Buffer>();
  readonly uploads = new Map<string, { key: string; parts: Map<number, Buffer> }>();
  readonly seen: string[] = [];
  /** Called before each request. Returns what to do instead, or nothing. */
  trouble: (method: string, key: string, query: URLSearchParams) => { status: number; code: string } | { say: string; status: number } | 'hang up' | 'half' | 'join fails' | void = () => undefined;
  page = 7;
  private server = http.createServer((req, res) => void this.answer(req, res).catch(() => res.destroy()));
  private number = 0;

  async start(): Promise<string> {
    await new Promise<void>((done) => this.server.listen(0, '127.0.0.1', done));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((done) => this.server.close(done));
  }

  private signed(req: http.IncomingMessage, url: URL, body: Buffer): boolean {
    const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(req.headers.authorization ?? '');
    if (!m || m[1] !== this.keyId || req.headers['x-amz-content-sha256'] !== sha(body)) return false;
    const [, , day, region, names, given] = m as unknown as string[];
    for (const h of Object.keys(req.headers)) if (h.startsWith('x-amz-') && !names!.split(';').includes(h)) return false;
    const query = url.search.slice(1).split('&').filter(Boolean).sort().join('&');
    const text = [req.method, url.pathname, query, ...names!.split(';').map((n) => `${n}:${String(req.headers[n])}`), '', names, sha(body)].join('\n');
    let key = mac(`AWS4${this.secret}`, day!);
    for (const part of [region!, 's3', 'aws4_request']) key = mac(key, part);
    return mac(key, `AWS4-HMAC-SHA256\n${String(req.headers['x-amz-date'])}\n${day}/${region}/s3/aws4_request\n${sha(text)}`).toString('hex') === given;
  }

  private async answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url!, 'http://s3');
    const [, bucket, ...rest] = url.pathname.split('/').map(decodeURIComponent);
    const key = rest.join('/');
    const q = url.searchParams;
    const method = req.method!;
    this.seen.push(`${method} ${key}${url.search}`);
    const say = (status: number, text = '', headers: Record<string, string> = {}) => void res.writeHead(status, headers).end(text);
    const error = (status: number, code: string) => say(status, `<?xml version="1.0"?><Error><Code>${code}</Code><Message>secret things</Message></Error>`);
    const todo = this.trouble(method, key, q);
    if (todo === 'hang up') return void res.destroy();
    if (typeof todo === 'object' && 'say' in todo) return say(todo.status, todo.say);
    if (typeof todo === 'object') return error(todo.status, todo.code);
    if (!this.signed(req, url, body)) return error(403, 'SignatureDoesNotMatch');
    if (bucket !== this.bucket) return error(404, 'NoSuchBucket');
    const etag = (d: Buffer) => ({ etag: `"${crypto.createHash('md5').update(d).digest('hex')}"` });

    if (method === 'GET' && q.has('uploads')) {
      return say(200, `<ListMultipartUploadsResult>${[...this.uploads].filter(([, u]) => u.key.startsWith(q.get('prefix') ?? '')).map(([id, u]) => `<Upload><Key>${xml(u.key)}</Key><UploadId>${id}</UploadId></Upload>`).join('')}</ListMultipartUploadsResult>`);
    }
    if (method === 'GET' && !key) {
      const prefix = q.get('prefix') ?? '';
      const slash = q.get('delimiter');
      const found = new Map<string, number | null>();
      for (const [name, data] of [...this.files].sort(([a], [b]) => (a < b ? -1 : 1))) {
        if (!name.startsWith(prefix)) continue;
        const end = slash ? name.indexOf(slash, prefix.length) : -1;
        if (end < 0) found.set(name, data.length);
        else found.set(name.slice(0, end + 1), null);
      }
      const all = [...found];
      const from = Number((q.get('continuation-token') ?? 'a&0').slice(2));
      const more = all.length > from + this.page;
      const rows = all.slice(from, from + this.page).map(([n, size]) => (size === null ? `<CommonPrefixes><Prefix>${xml(n)}</Prefix></CommonPrefixes>` : `<Contents><Key>${xml(n)}</Key><Size>${size}</Size></Contents>`));
      return say(200, `<?xml version="1.0"?><ListBucketResult xmlns="x"><IsTruncated>${more}</IsTruncated>${rows.join('')}${more ? `<NextContinuationToken>a&amp;${from + this.page}</NextContinuationToken>` : ''}</ListBucketResult>`);
    }
    if (method === 'POST' && q.has('uploads')) {
      const id = `up-${(this.number += 1)}`;
      this.uploads.set(id, { key, parts: new Map() });
      return say(200, `<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
    }
    const upload = q.has('uploadId') ? this.uploads.get(q.get('uploadId')!) : null;
    if (upload === undefined) return error(404, 'NoSuchUpload');
    if (method === 'POST' && upload) {
      if (todo === 'join fails') return error(200, 'InternalError');
      const named = [...body.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber><ETag>([^<]+)</g)];
      const parts = named.map(([, n, tag]) => (etag(upload.parts.get(Number(n)) ?? Buffer.alloc(0)).etag === tag ? upload.parts.get(Number(n))! : null));
      if (parts.includes(null) || new Set(parts.slice(0, -1).map((p) => p!.length)).size > 1) return error(400, 'InvalidPart');
      this.files.set(key, Buffer.concat(parts as Buffer[]));
      this.uploads.delete(q.get('uploadId')!);
      return say(200, '<CompleteMultipartUploadResult/>');
    }
    if (method === 'PUT') {
      if (body.length && req.headers['content-md5'] !== crypto.createHash('md5').update(body).digest('base64')) return error(400, 'InvalidRequest'); // As with a lock
      const from = req.headers['x-amz-copy-source'] as string | undefined;
      let data: Buffer | undefined = body;
      if (from) {
        data = this.files.get(decodeURIComponent(from).slice(bucket.length + 2));
        if (!data) return error(404, 'NoSuchKey');
        const range = /^bytes=(\d+)-(\d+)$/.exec((req.headers['x-amz-copy-source-range'] as string | undefined) ?? '');
        if (range) data = data.subarray(Number(range[1]), Number(range[2]) + 1);
      }
      if (upload) upload.parts.set(Number(q.get('partNumber')), data);
      else this.files.set(key, data);
      const copied = upload ? 'CopyPartResult' : 'CopyObjectResult';
      return say(200, from ? `<${copied}><ETag>${etag(data).etag.replaceAll('"', '&quot;')}</ETag></${copied}>` : '', etag(data));
    }
    if (method === 'DELETE') {
      if (upload) this.uploads.delete(q.get('uploadId')!);
      else this.files.delete(key);
      return say(204);
    }
    const data = this.files.get(key);
    if (!data) return error(404, 'NoSuchKey');
    const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
    const at = range ? Number(range[1]) : 0;
    if (range && req.headers['if-match'] !== etag(data).etag) return error(412, 'PreconditionFailed');
    res.writeHead(range ? 206 : 200, { ...etag(data), 'content-length': String(data.length - at), ...(range ? { 'content-range': `bytes ${at}-${data.length - 1}/${data.length}` } : {}) });
    if (todo === 'half') {
      res.write(data.subarray(at, at + Math.ceil((data.length - at) / 2)), () => setTimeout(() => res.destroy(), 20));
      return;
    }
    res.end(data.subarray(at));
  }
}

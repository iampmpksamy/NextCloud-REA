import { HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import { pipeline } from 'node:stream/promises';
import { fail } from '../../common/errors';
import type { Content } from './files.service';

const PDF = 'application/pdf';

const encoded = (name: string) => encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
export const attachment = (name: string) => `attachment; filename*=UTF-8''${encoded(name)}`;

/** First byte and last byte, both included. Null: send everything. */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | 'invalid' {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!m || (!m[1] && !m[2])) return null; // Unknown or several ranges may be ignored
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start > end || start >= size ? 'invalid' : { start, end };
}

/** Also parts of a file, and nothing if the reader has it already. */
export async function sendContent(req: Request, res: Response, { item, read }: Content, asPdf = false): Promise<void> {
  if (asPdf && item.mimeType !== PDF) fail(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'NOT_A_PDF', 'This is not a PDF file.');
  const etag = `"${item.sha256!}"`;
  const ifRange = req.headers['if-range'];
  const range = ifRange && ifRange !== etag ? null : parseRange(req.headers.range, item.size);
  if (range === 'invalid') {
    res.setHeader('Content-Range', `bytes */${item.size}`);
    fail(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE, 'INVALID_RANGE', 'This part of the file does not exist.');
  }
  const { start, end } = range ?? { start: 0, end: item.size - 1 };
  const unchanged = req.headers['if-none-match'] === etag;
  // Opened before any header is set: an error must not look like the file.
  const source = unchanged || req.method === 'HEAD' || item.size === 0 ? null : await read(start, end);

  res.setHeader('ETag', etag);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, no-cache');
  if (asPdf) {
    // The only thing the browser may open instead of saving. The fixed type makes sure that it is never read as a
    // page, whatever is inside, and only our own pages may show it.
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
  }
  if (unchanged) {
    res.status(HttpStatus.NOT_MODIFIED).end();
    return;
  }
  // Otherwise always a download, never a page: an uploaded HTML file must not run on this address.
  res.setHeader('Content-Type', asPdf ? PDF : (item.mimeType ?? 'application/octet-stream'));
  res.setHeader('Content-Disposition', asPdf ? `inline; filename*=UTF-8''${encoded(item.name)}` : attachment(item.name));
  if (range) {
    res.status(HttpStatus.PARTIAL_CONTENT);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${item.size}`);
  }
  res.setHeader('Content-Length', String(Math.max(0, end - start + 1)));
  if (!source) {
    res.end();
    return;
  }
  await pipeline(source, res).catch(() => res.destroy()); // The reader left, or the disk failed
}

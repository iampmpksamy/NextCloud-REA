import type { Readable } from 'node:stream';
import { crc32 } from 'node:zlib';

/** Folders end with a slash and have no content. */
export interface ZipEntry {
  path: string;
  hash: string | null;
  size: number;
  modifiedAt: Date;
}

const MAX_32 = 0xffffffff;
const UTF8 = 0x0800;
/** The checksum follows after the content, because it is only known then. */
const CHECKSUM_LATER = 0x0008;

interface Planned extends ZipEntry {
  name: Buffer;
  /** Too long for the old format */
  big: boolean;
  flags: number;
  offset: number;
  crc: number;
}

/** Both parts of the old date format, in UTC. The exact time stands in an extra field. */
function dosTime(d: Date): [time: number, date: number] {
  const year = Math.min(2107, Math.max(1980, d.getUTCFullYear()));
  if (year !== d.getUTCFullYear()) return [0, ((year - 1980) << 9) | (1 << 5) | 1];
  return [(d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1), ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate()];
}

function exactTime(d: Date): Buffer {
  const seconds = Math.floor(d.getTime() / 1000);
  if (seconds < -0x80000000 || seconds > 0x7fffffff) return Buffer.alloc(0);
  const b = Buffer.alloc(9);
  b.writeUInt16LE(0x5455, 0);
  b.writeUInt16LE(5, 2);
  b.writeUInt8(1, 4);
  b.writeInt32LE(seconds, 5);
  return b;
}

function longNumbers(values: number[]): Buffer {
  if (!values.length) return Buffer.alloc(0);
  const b = Buffer.alloc(4 + 8 * values.length);
  b.writeUInt16LE(0x0001, 0);
  b.writeUInt16LE(8 * values.length, 2);
  values.forEach((v, i) => b.writeBigUInt64LE(BigInt(v), 4 + 8 * i));
  return b;
}

function localHeader(e: Planned): Buffer {
  // Sizes stay empty here, as the format asks when the checksum comes later
  const extra = Buffer.concat([e.big ? longNumbers([0, 0]) : Buffer.alloc(0), exactTime(e.modifiedAt)]);
  const b = Buffer.alloc(30);
  const [time, date] = dosTime(e.modifiedAt);
  b.writeUInt32LE(0x04034b50, 0);
  b.writeUInt16LE(e.big ? 45 : 20, 4);
  b.writeUInt16LE(e.flags, 6);
  b.writeUInt16LE(time, 10);
  b.writeUInt16LE(date, 12);
  b.writeUInt32LE(e.big ? MAX_32 : 0, 18);
  b.writeUInt32LE(e.big ? MAX_32 : 0, 22);
  b.writeUInt16LE(e.name.length, 26);
  b.writeUInt16LE(extra.length, 28);
  return Buffer.concat([b, e.name, extra]);
}

function afterContent(e: Planned): Buffer {
  const b = Buffer.alloc(e.big ? 24 : 16);
  b.writeUInt32LE(0x08074b50, 0);
  b.writeUInt32LE(e.crc, 4);
  if (e.big) {
    b.writeBigUInt64LE(BigInt(e.size), 8);
    b.writeBigUInt64LE(BigInt(e.size), 16);
  } else {
    b.writeUInt32LE(e.size, 8);
    b.writeUInt32LE(e.size, 12);
  }
  return b;
}

function listed(e: Planned): Buffer {
  const far = e.offset >= MAX_32;
  const extra = Buffer.concat([longNumbers([...(e.big ? [e.size, e.size] : []), ...(far ? [e.offset] : [])]), exactTime(e.modifiedAt)]);
  const b = Buffer.alloc(46);
  const [time, date] = dosTime(e.modifiedAt);
  const folder = e.hash === null;
  b.writeUInt32LE(0x02014b50, 0);
  b.writeUInt16LE((3 << 8) | 45, 4); // Written as on Unix, so that the rights below count
  b.writeUInt16LE(e.big || far ? 45 : 20, 6);
  b.writeUInt16LE(e.flags, 8);
  b.writeUInt16LE(time, 12);
  b.writeUInt16LE(date, 14);
  b.writeUInt32LE(e.crc, 16);
  b.writeUInt32LE(e.big ? MAX_32 : e.size, 20);
  b.writeUInt32LE(e.big ? MAX_32 : e.size, 24);
  b.writeUInt16LE(e.name.length, 28);
  b.writeUInt16LE(extra.length, 30);
  b.writeUInt32LE((((folder ? 0o040755 : 0o100644) << 16) | (folder ? 0x10 : 0)) >>> 0, 38);
  b.writeUInt32LE(far ? MAX_32 : e.offset, 42);
  return Buffer.concat([b, e.name, extra]);
}

function ending(count: number, start: number, size: number): Buffer {
  const long = count >= 0xffff || start >= MAX_32 || size >= MAX_32;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Math.min(count, 0xffff), 8);
  end.writeUInt16LE(Math.min(count, 0xffff), 10);
  end.writeUInt32LE(Math.min(size, MAX_32), 12);
  end.writeUInt32LE(Math.min(start, MAX_32), 16);
  if (!long) return end;
  const more = Buffer.alloc(56 + 20);
  more.writeUInt32LE(0x06064b50, 0);
  more.writeBigUInt64LE(44n, 4);
  more.writeUInt16LE((3 << 8) | 45, 12);
  more.writeUInt16LE(45, 14);
  more.writeBigUInt64LE(BigInt(count), 24);
  more.writeBigUInt64LE(BigInt(count), 32);
  more.writeBigUInt64LE(BigInt(size), 40);
  more.writeBigUInt64LE(BigInt(start), 48);
  more.writeUInt32LE(0x07064b50, 56);
  more.writeBigUInt64LE(BigInt(start + size), 64);
  more.writeUInt32LE(1, 72);
  return Buffer.concat([more, end]);
}

/**
 * A ZIP file that is made while it is sent, without a copy on the disk. The content is not compressed:
 * pictures and videos would not become smaller, and so the length is known before. The browser shows
 * the progress, and notices when a download was cut off.
 */
export class Zip {
  readonly size: number;
  private readonly entries: Planned[];
  private readonly listStart: number;

  constructor(entries: ZipEntry[]) {
    let offset = 0;
    this.entries = entries.map((e) => {
      const p: Planned = { ...e, name: Buffer.from(e.path, 'utf8'), big: e.size >= MAX_32, flags: UTF8 | (e.size > 0 ? CHECKSUM_LATER : 0), offset, crc: 0 };
      offset += localHeader(p).length + p.size + (p.size > 0 ? afterContent(p).length : 0);
      return p;
    });
    this.listStart = offset;
    const listSize = this.entries.reduce((sum, e) => sum + listed(e).length, 0);
    this.size = offset + listSize + ending(entries.length, offset, listSize).length;
  }

  async *stream(open: (hash: string, size: number) => Promise<Readable>): AsyncGenerator<Buffer> {
    for (const e of this.entries) {
      yield localHeader(e);
      if (!e.size) continue;
      let sent = 0;
      for await (const chunk of (await open(e.hash!, e.size)) as AsyncIterable<Buffer>) {
        e.crc = crc32(chunk, e.crc);
        sent += chunk.length;
        yield chunk;
      }
      if (sent !== e.size) throw new Error(`Content ${e.hash!} ended after ${sent} of ${e.size} bytes`);
      yield afterContent(e);
    }
    let listSize = 0;
    for (let i = 0; i < this.entries.length; i += 1000) {
      const part = Buffer.concat(this.entries.slice(i, i + 1000).map(listed));
      listSize += part.length;
      yield part;
    }
    yield ending(this.entries.length, this.listStart, listSize);
  }
}

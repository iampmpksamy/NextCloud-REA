import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { Zip, type ZipEntry } from '../../apps/api/src/modules/files/zip';

const GB = 1024 ** 3;
const at = new Date('2026-12-24T10:20:30Z');
const file = (path: string, size: number): ZipEntry => ({ path, hash: 'x', size, modifiedAt: at });

describe('ZIP files', () => {
  it('knows its length before, also beyond the borders of the old format', async () => {
    // Zeros that are not really there: the same block again and again
    const block = Buffer.alloc(64 * 1024 * 1024);
    const zeros = (size: number) => Readable.from((function* () {
      for (let left = size; left > 0; left -= block.length) yield left < block.length ? block.subarray(0, left) : block;
    })());
    const zip = new Zip([file('big.bin', 4 * GB + 5), { path: 'folder/', hash: null, size: 0, modifiedAt: at }, file('after.txt', 3), file('empty', 0)]);
    let sent = 0;
    let tail = Buffer.alloc(0);
    for await (const part of zip.stream((_hash, size) => Promise.resolve(zeros(size)))) {
      sent += part.length;
      tail = Buffer.concat([tail, part.subarray(-600)]).subarray(-600);
    }
    expect(sent).toBe(zip.size);
    // The end of the new format points at the list
    const end = tail.indexOf(Buffer.from([0x50, 0x4b, 6, 6]));
    const start = Number(tail.readBigUInt64LE(end + 48));
    expect([Number(tail.readBigUInt64LE(end + 32)), start > 4 * GB]).toEqual([4, true]);
    expect(tail.readUInt32LE(tail.length - (sent - start))).toBe(0x02014b50);
  }, 60_000);

  it('keeps the length with very many entries', async () => {
    const zip = new Zip(Array.from({ length: 70_000 }, (_, i) => file(`f${i}`, 0)));
    let sent = 0;
    for await (const part of zip.stream(() => Promise.reject(new Error('nothing to read')))) sent += part.length;
    expect(sent).toBe(zip.size);
  });

  it('does not go on when content is shorter than it should be', async () => {
    const run = async () => {
      for await (const _ of new Zip([file('a', 10)]).stream(() => Promise.resolve(Readable.from([Buffer.alloc(9)])))) void _;
    };
    await expect(run()).rejects.toThrow('ended after 9 of 10');
  });
});

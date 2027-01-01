import crypto from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { fail, notFound } from '../../common/errors';
import { refuseNetworkFolder } from '../../common/network-folder';
import { syncDirectory } from '../../common/sync-directory';
import { APP_CONFIG, type AppConfig } from '../../config';

const HASH = /^[0-9a-f]{64}$/;

const exists = (file: string) =>
  fs.stat(file).then(
    () => true,
    (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return false;
      throw err;
    }
  );

export const contentPath = (dataDir: string, hash: string) => {
  if (!HASH.test(hash)) throw new Error('Invalid content hash');
  return path.join(dataDir, 'blobs', hash.slice(0, 2), hash.slice(2, 4), hash);
};

/** Goes together with the content: somebody may have deleted it because of what it shows. */
export const previewPath = (dataDir: string, hash: string) => path.join(dataDir, 'previews', hash.slice(0, 2), `${hash}.webp`);

/**
 * Content on disk. Finished files are named by their SHA-256 and never changed:
 *   blobs/ab/cd/abcd…   finished content
 *   uploads/<id>        content still arriving, on the same disk so that finishing is a rename
 *   previews/ab/abcd…   small pictures of finished content, which can be made again
 */
@Injectable()
export class BlobStore {
  private readonly blobs: string;
  private readonly uploads: string;
  private readonly marker: string;
  private readonly busy = new Set<string>();

  /** Where Linux says what is mounted. */
  mounts: string | undefined;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.blobs = path.join(config.dataDir, 'blobs');
    this.uploads = path.join(config.dataDir, 'uploads');
    this.marker = path.join(config.dataDir, 'instance-id');
  }

  refuseNetworkFolder(): Promise<void> {
    return refuseNetworkFolder(this.config.dataDir, this.mounts);
  }

  /**
   * The database and the data folder carry the same ID. Started with a wrong or empty folder, the
   * server would show files that it cannot open, so it refuses to start.
   */
  async start(databaseId: string | null, saveDatabaseId: (id: string) => Promise<void>): Promise<void> {
    await this.refuseNetworkFolder();
    await fs.mkdir(this.blobs, { recursive: true, mode: 0o700 });
    await fs.mkdir(this.uploads, { recursive: true, mode: 0o700 });
    const folderId = await fs.readFile(this.marker, 'utf8').then(
      (s) => s.trim(),
      (err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null;
        throw err;
      }
    );
    if (databaseId && databaseId === folderId) return;
    const folderEmpty = (await fs.readdir(this.blobs)).length === 0;
    // A restore was cut off before the database had its rows. The page for restoring can go on with it.
    const restoring = await fs.stat(path.join(this.config.dataDir, 'restore-in-progress')).then(() => true, () => false);
    if (databaseId || (!folderEmpty && !restoring)) {
      throw new Error(
        `FATAL: The data folder ${this.config.dataDir} does not belong to this database. ` +
          'Check that both come from the same installation or the same backup. Nothing was changed.'
      );
    }
    const id = folderId ?? crypto.randomUUID();
    await fs.writeFile(this.marker, `${id}\n`, { mode: 0o600, flush: true });
    await syncDirectory(this.config.dataDir);
    await saveDatabaseId(id);
  }

  private lastWrite: { at: number; ok: boolean } | null = null;
  /** For the health check, which asks every few seconds: writes at most once in five minutes, so disks may sleep. */
  async isHealthy(): Promise<boolean> {
    if (!this.lastWrite || !this.lastWrite.ok || Date.now() - this.lastWrite.at > 5 * 60_000) {
      this.lastWrite = { at: Date.now(), ok: await this.canWrite() };
    }
    return this.lastWrite.ok && (await this.freeBytes().then(() => true, () => false));
  }

  /** Really writes: a disk can be there and still refuse. */
  async canWrite(): Promise<boolean> {
    const file = path.join(this.uploads, `probe-${crypto.randomUUID()}`);
    try {
      await fs.writeFile(file, 'probe', { mode: 0o600, flush: true });
      return true;
    } catch {
      return false;
    } finally {
      await fs.rm(file, { force: true }).catch(() => undefined);
    }
  }

  async freeBytes(): Promise<number> {
    const s = await fs.statfs(this.config.dataDir);
    return s.bavail * s.bsize;
  }

  /**
   * Runs one thing at a time on an upload: sending bytes, finishing or cancelling. Otherwise bytes
   * that arrive after the checksum was computed could end up in stored content.
   */
  async exclusive<T>(uploadId: string, work: () => Promise<T>): Promise<T> {
    if (this.busy.has(uploadId)) {
      fail(HttpStatus.CONFLICT, 'UPLOAD_BUSY', 'The server is still working on this upload. Try again in a moment.');
    }
    this.busy.add(uploadId);
    try {
      return await work();
    } finally {
      this.busy.delete(uploadId);
    }
  }

  private partPath(uploadId: string): string {
    return path.join(this.uploads, uploadId);
  }

  private blobPath(hash: string): string {
    return contentPath(this.config.dataDir, hash);
  }

  async createPart(uploadId: string): Promise<void> {
    await fs.writeFile(this.partPath(uploadId), '', { mode: 0o600, flag: 'wx' });
  }

  async receivedBytes(uploadId: string): Promise<number> {
    try {
      return (await fs.stat(this.partPath(uploadId))).size;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') notFound('This upload is no longer available. Start again.');
      throw err;
    }
  }

  /** Bytes of all uploads that are still arriving. */
  async partBytes(): Promise<number> {
    const sizes = await Promise.all(
      (await this.listParts()).map((part) => fs.stat(this.partPath(part)).then((s) => s.size, () => 0))
    );
    return sizes.reduce((sum, size) => sum + size, 0);
  }

  /** Appends a chunk, inside exclusive(). After an interruption the bytes that did arrive are kept. */
  async append(uploadId: string, offset: number, total: number, maxChunk: number, body: Readable, look?: (chunk: Buffer) => void): Promise<number> {
    const file = this.partPath(uploadId);
    const received = await this.receivedBytes(uploadId);
    if (received !== offset) {
      fail(HttpStatus.CONFLICT, 'WRONG_OFFSET', 'Continue from the position the server reports.', { received });
    }
    const allowed = Math.min(maxChunk, total - offset);
    if ((await this.freeBytes()) - allowed < this.config.reservedDiskBytes) {
      fail(HttpStatus.INSUFFICIENT_STORAGE, 'DISK_FULL', 'The server has not enough free disk space.');
    }
    let seen = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _enc, done) {
        seen += chunk.length;
        look?.(chunk);
        done(seen > allowed ? new RangeError('too much data') : null, chunk);
      }
    });
    try {
      await pipeline(body, limit, createWriteStream(file, { flags: 'a' }));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ERR_STREAM_PREMATURE_CLOSE') {
        fail(HttpStatus.BAD_REQUEST, 'INTERRUPTED', 'The connection broke off. Continue from the received bytes.');
      }
      if (!(err instanceof RangeError)) throw err;
      await fs.truncate(file, offset);
      fail(HttpStatus.PAYLOAD_TOO_LARGE, 'TOO_MUCH_DATA', 'More data arrived than was announced.');
    }
    return offset + seen;
  }

  /**
   * Reads the whole upload back from disk, so the hash describes what was really stored. Inside
   * exclusive(). If a crash came between the rename and the commit, the bytes already lie under
   * the hash that was noted before.
   */
  async seal(uploadId: string, notedHash: string | null): Promise<{ hash: string; size: number }> {
    let file = this.partPath(uploadId);
    if (notedHash && !(await exists(file))) file = this.blobPath(notedHash);
    if (!(await exists(file))) notFound('This upload is no longer available. Start again.');
    const handle = await fs.open(file, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    const sha = crypto.createHash('sha256');
    let size = 0;
    for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) {
      sha.update(chunk);
      size += chunk.length;
    }
    return { hash: sha.digest('hex'), size };
  }

  /**
   * Moves a sealed upload to its final place. Call it inside the transaction that records it, while
   * holding the lock of this hash. Always renames, also if the content exists: that repairs it.
   */
  async adopt(uploadId: string, hash: string): Promise<void> {
    const target = this.blobPath(hash);
    if (!(await exists(this.partPath(uploadId)))) {
      // Moved before a crash, and checked by seal(). It may have been cleaned up since.
      if (await exists(target)) return;
      notFound('This upload is no longer available. Start again.');
    }
    const dir = path.dirname(target);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await replace(this.partPath(uploadId), target);
    await fs.rm(previewPath(this.config.dataDir, hash), { force: true }); // Perhaps of damaged content
    await syncDirectory(dir);
    await syncDirectory(path.dirname(dir));
    await syncDirectory(this.blobs);
  }

  async discardPart(uploadId: string): Promise<void> {
    await fs.rm(this.partPath(uploadId), { force: true });
  }

  /** Call only while holding the lock of this hash, after its last reference is gone. */
  async remove(hash: string): Promise<void> {
    await fs.rm(this.blobPath(hash), { force: true });
    await fs.rm(previewPath(this.config.dataDir, hash), { force: true });
  }

  contentPath(hash: string): string {
    return this.blobPath(hash);
  }

  async readPreview(hash: string): Promise<Buffer | null> {
    return fs.readFile(previewPath(this.config.dataDir, hash)).catch(() => null);
  }

  /**
   * The checksums of all stored content, in pieces. Whatever has another name or place is not ours:
   * it is not named here, and stays.
   */
  async *stored(): AsyncGenerator<string[]> {
    const names = (dir: string) =>
      fs.readdir(dir).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return [] as string[];
        throw err;
      });
    for (const first of await names(this.blobs)) {
      const found: string[] = [];
      for (const second of await names(path.join(this.blobs, first))) {
        for (const name of await names(path.join(this.blobs, first, second))) {
          if (HASH.test(name) && name.startsWith(first + second)) found.push(name);
        }
      }
      if (found.length) yield found;
    }
  }

  /** A restore onto this server has begun: its content comes before the database knows it. */
  async restoring(): Promise<boolean> {
    return exists(path.join(this.config.dataDir, 'restore-in-progress'));
  }

  /** Changes whenever the file is put there again, also with the same content. Null: not there. */
  async stamp(hash: string): Promise<string | null> {
    return fs.stat(this.blobPath(hash), { bigint: true }).then(
      (s) => `${s.size}-${s.ctimeNs}`,
      (err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null;
        throw err;
      }
    );
  }

  private swept = 0;
  /** What a crash in the middle of saving or deleting has left behind. Once a day, because it looks at every file. */
  async sweepPreviews(stopping: () => boolean): Promise<void> {
    if (Date.now() - this.swept < 24 * 60 * 60_000) return;
    const root = path.join(this.config.dataDir, 'previews');
    for (const dir of await fs.readdir(root).catch(() => [])) {
      for (const name of await fs.readdir(path.join(root, dir))) {
        if (stopping()) return;
        const file = path.join(root, dir, name);
        const hash = name.slice(0, 64);
        const left = name.endsWith('.part')
          ? await fs.stat(file).then((s) => Date.now() - s.mtimeMs > 60 * 60_000, () => false)
          : !HASH.test(hash) || !(await exists(this.blobPath(hash)));
        if (left) await fs.rm(file, { force: true });
      }
    }
    this.swept = Date.now();
  }

  /** Takes no space that is kept free for the rest of the server. */
  async savePreview(hash: string, data: Buffer): Promise<void> {
    if ((await this.freeBytes()) - data.length < this.config.reservedDiskBytes) return;
    const file = previewPath(this.config.dataDir, hash);
    const part = `${file}.${crypto.randomUUID()}.part`;
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
      await fs.writeFile(part, data, { mode: 0o600, flush: true });
      await fs.rename(part, file);
    } catch (err) {
      await fs.rm(part, { force: true });
      throw err;
    }
    // Deleted while the picture was made. `remove` takes the content first, so one of the two notices the other.
    if (!(await exists(this.blobPath(hash)))) await fs.rm(file, { force: true });
  }

  /** Fails before any header is sent if the content is missing or has the wrong size. */
  async open(hash: string, size: number, start: number, end: number): Promise<Readable> {
    const handle = await fs.open(this.blobPath(hash), 'r');
    const stat = await handle.stat();
    if (stat.size !== size) {
      await handle.close();
      throw new Error(`Stored content ${hash} has ${stat.size} bytes instead of ${size}`);
    }
    return handle.createReadStream({ start, end });
  }

  /** Parts whose upload no longer exists. */
  async listParts(): Promise<string[]> {
    return fs.readdir(this.uploads);
  }
}

/** Windows, where only tests run this server, replaces no file that somebody reads at this moment. */
async function replace(from: string, to: string): Promise<void> {
  for (let tries = 0; ; tries++) {
    try {
      return await fs.rename(from, to);
    } catch (err) {
      if (process.platform !== 'win32' || (err as NodeJS.ErrnoException).code !== 'EPERM' || tries === 40) throw err;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

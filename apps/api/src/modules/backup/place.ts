import crypto from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { syncDirectory } from '../../common/sync-directory';

/** Where backups lie. All names are relative, with "/" in between. Whatever is not there has the code ENOENT. */
export interface Place {
  readonly kind: 'disk' | 's3';
  /** For people. */
  readonly label: string;
  /** Called whenever something moves. */
  tick: () => void;
  /** Before it is chosen. Throws with the reason if backups cannot go there. */
  check(dataDir: string, allowSameDisk: boolean): Promise<void>;
  /** Names of files and folders directly in a folder. */
  list(folder: string): Promise<string[]>;
  exists(folder: string): Promise<boolean>;
  makeFolder(folder: string): Promise<void>;
  /** In bytes. Null: not there. */
  size(file: string): Promise<number | null>;
  /** Everything in a folder at once, by the last part of its name. Only where asking for each one is slow. */
  sizes?(folder: string): Promise<Map<string, number>>;
  read(file: string): Readable;
  /** Complete under its name and safe from a power cut, or not there at all. `size` is a hint. */
  write(file: string, source: AsyncIterable<Buffer>, size?: number): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(file: string): Promise<void>;
  /** What was removed in this folder stays removed, also after a power cut. */
  settle(folder: string): Promise<void>;
  /** Folders of one server get another name. Only where that is done in a moment. */
  renameFolders?(pairs: Array<[from: string, to: string]>): Promise<void>;
  /** What interrupted uploads left where no list shows it. */
  clearParts?(folder: string): Promise<void>;
}

/** Something that whoever set up the server can change. */
export class PlaceError extends Error {}

export class DiskPlace implements Place {
  readonly kind = 'disk';
  tick = () => undefined;

  constructor(readonly label: string) {}

  private at(name: string): string {
    return path.join(this.label, name);
  }

  async check(dataDir: string, allowSameDisk: boolean): Promise<void> {
    const target = await fs.stat(this.label).catch(() => null);
    if (!target?.isDirectory()) throw new PlaceError(`There is no backup disk: the folder ${this.label} does not exist. How to connect one: docs/INSTALL.md, Backup.`);
    if (!allowSameDisk && target.dev === (await fs.stat(dataDir)).dev) {
      throw new PlaceError('This folder is on the same disk as your files. If that disk fails, both are lost. Is the backup disk connected?');
    }
  }

  list(folder: string): Promise<string[]> {
    return fs.readdir(this.at(folder));
  }

  exists(folder: string): Promise<boolean> {
    return fs.stat(this.at(folder)).then(() => true, missing(false));
  }

  async makeFolder(folder: string): Promise<void> {
    await fs.mkdir(this.at(folder), { recursive: true });
  }

  size(file: string): Promise<number | null> {
    return fs.stat(this.at(file)).then((s) => s.size, missing(null));
  }

  read(file: string): Readable {
    return createReadStream(this.at(file));
  }

  async write(name: string, source: AsyncIterable<Buffer>): Promise<void> {
    const file = this.at(name);
    const folder = path.dirname(file);
    // A new folder has to survive a power cut too
    if (await fs.mkdir(folder, { recursive: true })) await syncDirectory(path.dirname(folder));
    const part = `${file}.${crypto.randomBytes(4).toString('hex')}.part`;
    try {
      await pipeline(source, createWriteStream(part, { flush: true }));
      await fs.rename(part, file);
    } catch (err) {
      await fs.rm(part, { force: true }).catch(() => undefined);
      throw err;
    }
    await syncDirectory(folder);
  }

  async rename(from: string, to: string): Promise<void> {
    await fs.rename(this.at(from), this.at(to));
    await syncDirectory(path.dirname(this.at(to)));
  }

  async remove(file: string): Promise<void> {
    await fs.rm(this.at(file), { force: true });
  }

  settle(folder: string): Promise<void> {
    return syncDirectory(this.at(folder));
  }

  async renameFolders(pairs: Array<[string, string]>): Promise<void> {
    for (const [from, to] of pairs) await fs.rename(this.at(from), this.at(to));
    await syncDirectory(this.label);
  }
}

function missing<T>(value: T): (err: NodeJS.ErrnoException) => T {
  return (err) => {
    // Any other trouble must not look as if nothing were there
    if (err.code === 'ENOENT') return value;
    throw err;
  };
}

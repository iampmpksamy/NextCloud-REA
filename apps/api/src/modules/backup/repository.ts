import crypto from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { syncDirectory } from '../../common/sync-directory';
import { DamagedBackupError, decrypt, encrypt, encryptedSize, masterKey, WrongKeyError } from './format';

const MARKER = '6dainas-backup.json';
const PROOF = 'this key fits';
const NAME = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ-[0-9a-f]{6}$/;

/** What is known about a backup without opening it again. Encrypted like everything else. */
export interface Report {
  createdAt: string;
  appVersion: string;
  people: number;
  files: number;
  bytes: number;
  copied: number;
  seconds: number;
  /** Content that could not be read on the server. Empty: the backup is complete. */
  unreadable: string[];
}
export interface BackupEntry {
  name: string;
  keyNumber: number;
  createdAt: string;
}

/** Whether a disk is there, and which one. Without its marker, the folder is only the empty place where the disk belongs. */
export async function readMarker(folder: string): Promise<string | null> {
  const text = await fs.readFile(path.join(folder, MARKER), 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (text === null) return null;
  const { id } = JSON.parse(text) as { id?: string };
  if (!id) throw new DamagedBackupError(`${MARKER} is damaged.`);
  return id;
}

/** Makes a folder the place for backups. */
export async function prepareFolder(folder: string): Promise<string> {
  const known = await readMarker(folder);
  if (known) return known;
  const id = crypto.randomUUID();
  const about = 'Encrypted backups of a 6DAiNAS Cloud server. They can be read only with the recovery key.';
  await fs.writeFile(path.join(folder, MARKER), `${JSON.stringify({ format: 1, id, about }, null, 2)}\n`, { flush: true });
  await syncDirectory(folder);
  return id;
}

/** Every backup that was finished, newest first. Needs no key. */
export async function listBackups(folder: string): Promise<BackupEntry[]> {
  const found: BackupEntry[] = [];
  for (const dir of await fs.readdir(folder)) {
    const keyNumber = Number(/^key-(\d+)$/.exec(dir)?.[1] ?? 0);
    if (!keyNumber) continue;
    for (const file of await fs.readdir(path.join(folder, dir, 'backups')).catch(() => [] as string[])) {
      const name = file.replace(/\.backup$/, '');
      if (name === file || !NAME.test(name)) continue;
      found.push({ name, keyNumber, createdAt: `${name.slice(0, 10)}T${name.slice(11, 19).replace(/-/g, ':')}Z` });
    }
  }
  return found.sort((a, b) => b.name.localeCompare(a.name));
}

/** Without the key: the list and its report. The content is tidied up separately. */
export async function removeBackupFiles(folder: string, b: BackupEntry): Promise<void> {
  const dir = path.join(folder, `key-${b.keyNumber}`, 'backups');
  for (const ending of ['backup', 'report']) await fs.rm(path.join(dir, `${b.name}.${ending}`), { force: true });
  await syncDirectory(dir);
}

/**
 * One folder per recovery key. A new key starts a new one, because it must not open what was
 * written with the old key, and the other way round.
 *
 *   6dainas-backup.json          which disk this is
 *   key-1/proof                  tells a wrong key from a damaged backup
 *   key-1/content/ab/abcd…       content, stored once, under a name that reveals nothing
 *   key-1/backups/<time>.backup  database, server key and the list of content
 *   key-1/backups/<time>.report  what happened
 */
export class BackupFolder {
  private readonly dir: string;
  private readonly nameKey: Buffer;

  private constructor(
    readonly folder: string,
    readonly keyNumber: number,
    private readonly key: Buffer
  ) {
    this.dir = path.join(folder, `key-${keyNumber}`);
    this.nameKey = Buffer.from(crypto.hkdfSync('sha256', key, '', 'dainas-backup:names', 32));
  }

  static async open(folder: string, keyNumber: number, recoveryKey: string, create: boolean): Promise<BackupFolder> {
    const repo = new BackupFolder(folder, keyNumber, await masterKey(recoveryKey));
    const proof = path.join(repo.dir, 'proof');
    const exists = await fs.stat(proof).then(() => true, () => false);
    if (exists) {
      const text = await repo.readAll(proof, 'proof').catch((err: unknown) => {
        if (err instanceof DamagedBackupError) throw new WrongKeyError(`This is not recovery key number ${keyNumber}.`);
        throw err;
      });
      if (text !== PROOF) throw new WrongKeyError(`This is not recovery key number ${keyNumber}.`);
    } else if (create) {
      await fs.mkdir(path.join(repo.dir, 'content'), { recursive: true });
      await fs.mkdir(path.join(repo.dir, 'backups'), { recursive: true });
      await repo.write(proof, 'proof', [PROOF]);
    } else {
      throw new DamagedBackupError(`There is no backup with key number ${keyNumber} here.`);
    }
    return repo;
  }

  static newName(now = new Date()): string {
    return `${now.toISOString().slice(0, 19).replace(/:/g, '-')}Z-${crypto.randomBytes(3).toString('hex')}`;
  }

  private contentPath(hash: string): string {
    const name = crypto.createHmac('sha256', this.nameKey).update(hash).digest('hex');
    return path.join(this.dir, 'content', name.slice(0, 2), name);
  }

  private backupPath(name: string, ending: 'backup' | 'report'): string {
    if (!NAME.test(name)) throw new Error('There is no backup with this name.');
    return path.join(this.dir, 'backups', `${name}.${ending}`);
  }

  /** Complete under its name, or not there at all. */
  private async write(file: string, purpose: string, source: AsyncIterable<Buffer | string> | Iterable<string>): Promise<void> {
    const part = `${file}.${crypto.randomBytes(4).toString('hex')}.part`;
    try {
      await pipeline(encrypt(this.key, purpose, Readable.from(source)), createWriteStream(part, { flush: true }));
      await fs.rename(part, file);
    } catch (err) {
      await fs.rm(part, { force: true }).catch(() => undefined);
      throw err;
    }
    await syncDirectory(path.dirname(file));
  }

  private async readAll(file: string, purpose: string): Promise<string> {
    const parts: Buffer[] = [];
    for await (const piece of decrypt(this.key, purpose, createReadStream(file))) parts.push(piece);
    return Buffer.concat(parts).toString('utf8');
  }

  /** There, and as long as it should be. Whether it is right, only `readContent` can say. */
  async hasContent(hash: string, size: number): Promise<boolean> {
    return fs.stat(this.contentPath(hash)).then((s) => s.size === encryptedSize(size), () => false);
  }

  async writeContent(hash: string, source: AsyncIterable<Buffer>): Promise<void> {
    const file = this.contentPath(hash);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const digest = crypto.createHash('sha256');
    async function* checked(): AsyncGenerator<Buffer> {
      for await (const chunk of source) {
        digest.update(chunk);
        yield chunk;
      }
      // Before the last piece is written, so a damaged file never gets a name on the backup disk
      if (digest.digest('hex') !== hash) throw new DamagedBackupError('The file on the server is damaged.');
    }
    await this.write(file, `content:${hash}`, checked());
  }

  /** The content, checked piece by piece and against its checksum at the end. */
  async *readContent(hash: string): AsyncGenerator<Buffer> {
    const digest = crypto.createHash('sha256');
    for await (const piece of decrypt(this.key, `content:${hash}`, createReadStream(this.contentPath(hash)))) {
      digest.update(piece);
      yield piece;
    }
    if (digest.digest('hex') !== hash) throw new DamagedBackupError('This file of the backup is damaged.');
  }

  /** Out of the way, so that the next backup copies it again. */
  async setAside(hash: string): Promise<void> {
    const file = this.contentPath(hash);
    await fs.rename(file, `${file}.damaged`).catch(() => undefined);
  }

  /** Deletes all content except what is needed, and what interrupted runs left behind. */
  async sweep(needed: Set<string>, goOn: () => void): Promise<number> {
    const keep = new Set([...needed].map((hash) => path.basename(this.contentPath(hash))));
    const root = path.join(this.dir, 'content');
    let gone = 0;
    for (const sub of await fs.readdir(root)) {
      for (const file of await fs.readdir(path.join(root, sub))) {
        goOn();
        if (keep.has(file)) continue;
        await fs.rm(path.join(root, sub, file), { force: true });
        gone += 1;
      }
    }
    return gone;
  }

  writeBackup(name: string, lines: AsyncIterable<Buffer>): Promise<void> {
    return this.write(`${this.backupPath(name, 'backup')}.unfinished`, `backup:${name}`, lines);
  }

  /** From now on it counts. */
  async finishBackup(name: string, report: Report): Promise<void> {
    await this.write(this.backupPath(name, 'report'), `report:${name}`, [JSON.stringify(report)]);
    const file = this.backupPath(name, 'backup');
    await fs.rename(`${file}.unfinished`, file);
    await syncDirectory(path.dirname(file));
  }

  async dropUnfinished(name: string): Promise<void> {
    await fs.rm(`${this.backupPath(name, 'backup')}.unfinished`, { force: true });
    await fs.rm(this.backupPath(name, 'report'), { force: true });
  }

  readBackup(name: string, unfinished = false): AsyncGenerator<Buffer> {
    const file = this.backupPath(name, 'backup');
    return decrypt(this.key, `backup:${name}`, createReadStream(unfinished ? `${file}.unfinished` : file));
  }

  async readReport(name: string): Promise<Report> {
    return JSON.parse(await this.readAll(this.backupPath(name, 'report'), `report:${name}`)) as Report;
  }
}

import crypto from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { syncDirectory } from '../../common/sync-directory';
import { BackupDiskError, DamagedBackupError, decrypt, encrypt, encryptedSize, masterKey, UnreadableBackupError, WrongKeyError } from './format';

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
  /** Which server made it. */
  server: string;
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

const FOLDER = /^server-([0-9a-f]{12})-key-(\d+)$/;
export const newServerId = () => crypto.randomBytes(6).toString('hex');
const folderOf = (server: string, keyNumber: number) => `server-${server}-key-${keyNumber}`;
const orNothing = (err: NodeJS.ErrnoException): string[] => {
  // Any other trouble must not look like "there are no backups"
  if (err.code === 'ENOENT') return [];
  throw err;
};

/** Every backup that was finished, of every server that uses this disk, newest first. Needs no key. */
export async function listBackups(folder: string): Promise<BackupEntry[]> {
  const found: BackupEntry[] = [];
  for (const dir of await fs.readdir(folder)) {
    const [, server, key] = FOLDER.exec(dir) ?? [];
    if (!server) continue;
    for (const file of await fs.readdir(path.join(folder, dir, 'backups')).catch(orNothing)) {
      const name = file.replace(/\.backup$/, '');
      if (name === file || !NAME.test(name)) continue;
      found.push({ name, server, keyNumber: Number(key), createdAt: `${name.slice(0, 10)}T${name.slice(11, 19).replace(/-/g, ':')}Z` });
    }
  }
  return found.sort((a, b) => b.name.localeCompare(a.name));
}

/** Highest key number of one server. */
export async function highestKey(folder: string, server: string): Promise<number> {
  const numbers = (await fs.readdir(folder)).map((d) => FOLDER.exec(d)).filter((m) => m?.[1] === server).map((m) => Number(m![2]));
  return Math.max(0, ...numbers);
}

/** The folders get another owner. If the old server still lives, it finds nothing and starts anew: no harm to either. */
export async function takeOver(folder: string, from: string, to: string): Promise<void> {
  for (const dir of await fs.readdir(folder)) {
    const [, server, key] = FOLDER.exec(dir) ?? [];
    if (server === from) await fs.rename(path.join(folder, dir), path.join(folder, folderOf(to, Number(key))));
  }
  await syncDirectory(folder);
}

/** Without the key: the list and its report. The content is tidied up separately. */
export async function removeBackupFiles(folder: string, b: BackupEntry): Promise<void> {
  const dir = path.join(folder, folderOf(b.server, b.keyNumber), 'backups');
  for (const ending of ['backup', 'report']) await fs.rm(path.join(dir, `${b.name}.${ending}`), { force: true });
  await syncDirectory(dir);
}

/**
 * One folder per server and recovery key. Servers never share one, so none can remove what another
 * needs, not even a copy of a server that was restored to try it out.
 *
 *   6dainas-backup.json                           which disk this is
 *   server-1a2b…-key-1/proof, proof-2             tells a wrong key from a damaged backup
 *   server-1a2b…-key-1/content/ab/abcd…           content, stored once, under a name that reveals nothing
 *   server-1a2b…-key-1/backups/<time>.backup      database, server key and the list of content
 *   server-1a2b…-key-1/backups/<time>.report      what happened
 */
export class BackupFolder {
  private readonly dir: string;
  private readonly nameKey: Buffer;
  /** Called for every piece, so that somebody can see that it still moves. */
  tick: () => void = () => undefined;

  private constructor(
    readonly folder: string,
    readonly server: string,
    readonly keyNumber: number,
    private readonly key: Buffer
  ) {
    this.dir = path.join(folder, folderOf(server, keyNumber));
    this.nameKey = Buffer.from(crypto.hkdfSync('sha256', key, '', 'dainas-backup:names', 32));
  }

  static async open(folder: string, server: string, keyNumber: number, recoveryKey: string, create: boolean): Promise<BackupFolder> {
    const repo = new BackupFolder(folder, server, keyNumber, await masterKey(recoveryKey));
    const exists = await fs.stat(repo.dir).then(() => true, (err: NodeJS.ErrnoException) => orNothing(err).length > 0);
    if (!exists && !create) throw new DamagedBackupError(`There is no backup with key number ${keyNumber} here.`);
    await fs.mkdir(path.join(repo.dir, 'content'), { recursive: true }).catch((err: NodeJS.ErrnoException) => {
      if (create) throw err; // Reading needs no right to write
    });
    await fs.mkdir(path.join(repo.dir, 'backups'), { recursive: true }).catch((err: NodeJS.ErrnoException) => {
      if (create) throw err;
    });
    if (!(await repo.fits(create))) throw new WrongKeyError(`This is not recovery key number ${keyNumber}.`);
    return repo;
  }

  /** A damaged proof must not lock out intact backups. So a list that opens proves the key as well. */
  private async fits(create: boolean): Promise<boolean> {
    const proofs = ['proof', 'proof-2'].map((p) => path.join(this.dir, p));
    const good = await Promise.all(proofs.map((p) => this.readAll(p, 'proof').then((t) => t === PROOF, () => false)));
    let right = good.some(Boolean);
    if (!right) {
      const lists = (await fs.readdir(path.join(this.dir, 'backups')).catch(orNothing)).filter((f) => f.endsWith('.backup')).sort().reverse();
      for (const file of lists) {
        right = await this.opens(path.join(this.dir, 'backups', file), `backup:${file.slice(0, -7)}`);
        if (right) break;
      }
      // Nothing was backed up here yet, so there is nothing that another key could belong to
      if (!right && !lists.length) right = create;
    }
    if (right) for (const [i, p] of proofs.entries()) if (!good[i]) await this.write(p, 'proof', [PROOF]).catch(() => undefined);
    return right;
  }

  private async opens(file: string, purpose: string): Promise<boolean> {
    try {
      for await (const piece of decrypt(this.key, purpose, createReadStream(file))) return piece.length >= 0;
    } catch {
      // Wrong key, or damaged at the very beginning
    }
    return false;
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
    return fs.stat(this.contentPath(hash)).then(
      (s) => s.size === encryptedSize(size),
      (err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return false;
        throw new BackupDiskError(`The backup disk could not be read (${err.code}). No backup was removed.`);
      }
    );
  }

  async writeContent(hash: string, source: AsyncIterable<Buffer>): Promise<void> {
    const file = this.contentPath(hash);
    // The new folder has to survive a power cut too
    if (await fs.mkdir(path.dirname(file), { recursive: true })) await syncDirectory(path.dirname(path.dirname(file)));
    const digest = crypto.createHash('sha256');
    const tick = () => this.tick();
    async function* checked(): AsyncGenerator<Buffer> {
      for await (const chunk of source) {
        digest.update(chunk);
        tick();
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
    const source = createReadStream(this.contentPath(hash));
    try {
      for await (const piece of decrypt(this.key, `content:${hash}`, source)) {
        digest.update(piece);
        this.tick();
        yield piece;
      }
    } catch (err) {
      if (err instanceof DamagedBackupError || !(err as NodeJS.ErrnoException).code) throw err;
      throw new UnreadableBackupError(`The backup disk could not read a file (${(err as NodeJS.ErrnoException).code}).`);
    } finally {
      source.destroy();
    }
    if (digest.digest('hex') !== hash) throw new DamagedBackupError('This file of the backup is damaged.');
  }

  /** Out of the way, so that the next backup copies it again. False: it still lies there, for example because the disk became read-only. */
  async setAside(hash: string): Promise<boolean> {
    const file = this.contentPath(hash);
    return fs.rename(file, `${file}.damaged`).then(() => true, (err: NodeJS.ErrnoException) => err.code === 'ENOENT');
  }

  /** Deletes all content except what is needed, and what interrupted runs left behind. */
  async sweep(needed: Set<string>, goOn: () => void): Promise<number> {
    const keep = new Set([...needed].map((hash) => path.basename(this.contentPath(hash))));
    const root = path.join(this.dir, 'content');
    let gone = 0;
    for (const sub of await fs.readdir(root)) {
      const files = new Set(await fs.readdir(path.join(root, sub)));
      for (const file of files) {
        goOn();
        this.tick();
        if (keep.has(file)) continue;
        // Set aside as damaged, still needed, and not copied again yet: perhaps somebody can save it
        const name = file.replace(/\.damaged$/, '');
        if (name !== file && keep.has(name) && !files.has(name)) continue;
        await fs.rm(path.join(root, sub, file), { force: true });
        gone += 1;
      }
    }
    const lists = path.join(this.dir, 'backups');
    for (const file of await fs.readdir(lists)) if (/\.(unfinished|part)$/.test(file)) await fs.rm(path.join(lists, file), { force: true });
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

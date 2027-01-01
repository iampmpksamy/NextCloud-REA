import crypto from 'node:crypto';
import path from 'node:path/posix';
import { Readable } from 'node:stream';
import { BackupDiskError, DamagedBackupError, decrypt, encrypt, encryptedSize, masterKey, UnreadableBackupError, WrongKeyError } from './format';
import type { Place } from './place';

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

async function readText(place: Place, file: string): Promise<string> {
  const parts: Buffer[] = [];
  let length = 0;
  for await (const chunk of place.read(file)) {
    parts.push(chunk as Buffer);
    length += (chunk as Buffer).length;
    if (length > 64 * 1024) throw new DamagedBackupError(`${file} is damaged.`);
  }
  return Buffer.concat(parts).toString('utf8');
}

/** Whether a disk is there, and which one. Without its marker, the folder is only the empty place where the disk belongs. */
export async function readMarker(place: Place): Promise<string | null> {
  const text = await readText(place, MARKER).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (text === null) return null;
  const { id } = JSON.parse(text) as { id?: string };
  if (!id) throw new DamagedBackupError(`${MARKER} is damaged.`);
  return id;
}

/** Makes a folder the place for backups. */
export async function prepareFolder(place: Place): Promise<string> {
  const known = await readMarker(place);
  if (known) return known;
  const id = crypto.randomUUID();
  const about = 'Encrypted backups of a 6DAiNAS Cloud server. They can be read only with the recovery key.';
  await place.write(MARKER, Readable.from([Buffer.from(`${JSON.stringify({ format: 1, id, about }, null, 2)}\n`)]));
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
/** Storage that does not answer says nothing about keys. */
const notTrouble = (err: unknown): false => {
  if (err instanceof BackupDiskError) throw err;
  return false;
};

/** Every backup that was finished, of every server that uses this disk, newest first. Needs no key. */
export async function listBackups(place: Place): Promise<BackupEntry[]> {
  const found: BackupEntry[] = [];
  for (const dir of await place.list('')) {
    const [, server, key] = FOLDER.exec(dir) ?? [];
    if (!server) continue;
    for (const file of await place.list(`${dir}/backups`).catch(orNothing)) {
      const name = file.replace(/\.backup$/, '');
      if (name === file || !NAME.test(name)) continue;
      found.push({ name, server, keyNumber: Number(key), createdAt: `${name.slice(0, 10)}T${name.slice(11, 19).replace(/-/g, ':')}Z` });
    }
  }
  return found.sort((a, b) => b.name.localeCompare(a.name));
}

/** Highest key number of one server. */
export async function highestKey(place: Place, server: string): Promise<number> {
  const numbers = (await place.list('')).map((d) => FOLDER.exec(d)).filter((m) => m?.[1] === server).map((m) => Number(m![2]));
  return Math.max(0, ...numbers);
}

/** The folders get another owner. If the old server still lives, it finds nothing and starts anew: no harm to either. */
export async function takeOver(place: Place, from: string, to: string): Promise<void> {
  const pairs: Array<[string, string]> = [];
  for (const dir of await place.list('')) {
    const [, server, key] = FOLDER.exec(dir) ?? [];
    if (server === from) pairs.push([dir, folderOf(to, Number(key))]);
  }
  await place.renameFolders!(pairs);
}

/*
 * Where folders cannot be renamed in a moment, the new server goes on in the folder of the old one.
 * Then only one of the two may write there: the one whose mark lies beside it.
 */
const writerFile = (server: string) => `server-${server}.writer`;
export async function readWriter(place: Place, server: string): Promise<string | null> {
  return readText(place, writerFile(server)).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
}
export async function becomeWriter(place: Place, server: string, mark: string): Promise<void> {
  await place.write(writerFile(server), Readable.from([Buffer.from(mark)]));
}

/** Without the key: the list and its report. The content is tidied up separately. */
export async function removeBackupFiles(place: Place, b: BackupEntry): Promise<void> {
  for (const ending of ['backup', 'report']) await place.remove(`${folderOf(b.server, b.keyNumber)}/backups/${b.name}.${ending}`);
  await place.settle(`${folderOf(b.server, b.keyNumber)}/backups`);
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
  /** What lies there, where asking for each file is slow. */
  private there: Map<string, number> | null = null;
  /** Called for every piece, so that somebody can see that it still moves. */
  tick: () => void = () => undefined;

  private constructor(
    private readonly place: Place,
    readonly server: string,
    readonly keyNumber: number,
    private readonly key: Buffer
  ) {
    this.dir = folderOf(server, keyNumber);
    this.nameKey = Buffer.from(crypto.hkdfSync('sha256', key, '', 'dainas-backup:names', 32));
  }

  static async open(place: Place, server: string, keyNumber: number, recoveryKey: string, create: boolean): Promise<BackupFolder> {
    const repo = new BackupFolder(place, server, keyNumber, await masterKey(recoveryKey));
    if (!create && !(await place.exists(repo.dir))) throw new DamagedBackupError(`There is no backup with key number ${keyNumber} here.`);
    await place.makeFolder(path.join(repo.dir, 'content')).catch((err: NodeJS.ErrnoException) => {
      if (create) throw err; // Reading needs no right to write
    });
    await place.makeFolder(path.join(repo.dir, 'backups')).catch((err: NodeJS.ErrnoException) => {
      if (create) throw err;
    });
    if (!(await repo.fits(create))) throw new WrongKeyError(`This is not recovery key number ${keyNumber}.`);
    return repo;
  }

  /** A damaged proof must not lock out intact backups. So a list that opens proves the key as well. */
  private async fits(create: boolean): Promise<boolean> {
    const proofs = ['proof', 'proof-2'].map((p) => path.join(this.dir, p));
    const good = await Promise.all(proofs.map((p) => this.readAll(p, 'proof').then((t) => t === PROOF, notTrouble)));
    let right = good.some(Boolean);
    if (!right) {
      const lists = (await this.place.list(path.join(this.dir, 'backups')).catch(orNothing)).filter((f) => f.endsWith('.backup')).sort().reverse();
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
      for await (const piece of decrypt(this.key, purpose, this.place.read(file))) return piece.length >= 0;
    } catch (err) {
      return notTrouble(err); // Wrong key, or damaged at the very beginning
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
  private write(file: string, purpose: string, source: AsyncIterable<Buffer | string> | Iterable<string>, size?: number): Promise<void> {
    return this.place.write(file, encrypt(this.key, purpose, Readable.from(source)), size);
  }

  private async readAll(file: string, purpose: string): Promise<string> {
    const parts: Buffer[] = [];
    for await (const piece of decrypt(this.key, purpose, this.place.read(file))) parts.push(piece);
    return Buffer.concat(parts).toString('utf8');
  }

  /** There, and as long as it should be. Whether it is right, only `readContent` can say. */
  async hasContent(hash: string, size: number): Promise<boolean> {
    const file = this.contentPath(hash);
    if (this.place.sizes) {
      this.there ??= await this.place.sizes(path.join(this.dir, 'content'));
      return this.there.get(path.basename(file)) === encryptedSize(size);
    }
    const there = await this.place.size(file).catch((err: NodeJS.ErrnoException) => {
      throw new BackupDiskError(`The backup disk could not be read (${err.code}). No backup was removed.`);
    });
    return there === encryptedSize(size);
  }

  /** The next `hasContent` asks the disk, not the memory. */
  lookAgain(): void {
    this.there = null;
  }

  async writeContent(hash: string, source: AsyncIterable<Buffer>, size: number): Promise<void> {
    const file = this.contentPath(hash);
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
    await this.write(file, `content:${hash}`, checked(), encryptedSize(size));
    this.there?.set(path.basename(file), encryptedSize(size));
  }

  /** The content, checked piece by piece and against its checksum at the end. */
  async *readContent(hash: string): AsyncGenerator<Buffer> {
    const digest = crypto.createHash('sha256');
    const source = this.place.read(this.contentPath(hash));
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
    this.there?.delete(path.basename(file));
    return this.place.rename(file, `${file}.damaged`).then(() => true, (err: NodeJS.ErrnoException) => err.code === 'ENOENT');
  }

  /** Deletes all content except what is needed, and what interrupted runs left behind. */
  async sweep(needed: Set<string>, goOn: () => void): Promise<number> {
    const keep = new Set([...needed].map((hash) => path.basename(this.contentPath(hash))));
    const root = path.join(this.dir, 'content');
    let gone = 0;
    for (const sub of await this.place.list(root)) {
      const files = new Set(await this.place.list(path.join(root, sub)));
      for (const file of files) {
        goOn();
        this.tick();
        if (keep.has(file)) continue;
        // Set aside as damaged, still needed, and not copied again yet: perhaps somebody can save it
        const name = file.replace(/\.damaged$/, '');
        if (name !== file && keep.has(name) && !files.has(name)) continue;
        await this.place.remove(path.join(root, sub, file));
        gone += 1;
      }
    }
    const lists = path.join(this.dir, 'backups');
    for (const file of await this.place.list(lists)) if (/\.(unfinished|part)$/.test(file)) await this.place.remove(path.join(lists, file));
    // A key for the storage may lack this right, and some services cannot do it
    await this.place.clearParts?.(this.dir).catch(() => undefined);
    this.there = null;
    return gone;
  }

  writeBackup(name: string, lines: AsyncIterable<Buffer>): Promise<void> {
    return this.write(`${this.backupPath(name, 'backup')}.unfinished`, `backup:${name}`, lines);
  }

  /** From now on it counts. */
  async finishBackup(name: string, report: Report): Promise<void> {
    await this.write(this.backupPath(name, 'report'), `report:${name}`, [JSON.stringify(report)]);
    const file = this.backupPath(name, 'backup');
    await this.place.rename(`${file}.unfinished`, file).catch(async (err: unknown) => {
      // Only the old name could not be removed. The next clean-up does it
      if ((await this.place.size(file)) === null) throw err;
    });
  }

  async dropUnfinished(name: string): Promise<void> {
    await this.place.remove(`${this.backupPath(name, 'backup')}.unfinished`);
    // Without its report nobody would know what a finished one is worth
    if ((await this.place.size(this.backupPath(name, 'backup'))) === null) await this.place.remove(this.backupPath(name, 'report'));
  }

  readBackup(name: string, unfinished = false): AsyncGenerator<Buffer> {
    const file = this.backupPath(name, 'backup');
    return decrypt(this.key, `backup:${name}`, this.place.read(unfinished ? `${file}.unfinished` : file));
  }

  async readReport(name: string): Promise<Report> {
    return JSON.parse(await this.readAll(this.backupPath(name, 'report'), `report:${name}`)) as Report;
  }
}

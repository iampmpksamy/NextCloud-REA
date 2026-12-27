import crypto from 'node:crypto';

/**
 * Encrypted files of a backup. Each file has its own key, made from the recovery key, a random salt
 * and its purpose. The content is split into pieces of 1 MiB, each sealed with AES-256-GCM. The
 * number of the piece and whether it is the last one are part of the seal, so pieces cannot be
 * swapped, repeated or left out, and a file that was cut off is noticed.
 *
 *   "D6B1" | salt, 32 bytes | piece 0 + tag | piece 1 + tag | …
 */
const MAGIC = Buffer.from('D6B1');
const SALT = 32;
const TAG = 16;
export const PIECE = 1024 * 1024;

export class DamagedBackupError extends Error {}
/** The disk could not give out what lies on it. For whoever needs the file it is the same as damaged. */
export class UnreadableBackupError extends DamagedBackupError {}
export class WrongKeyError extends Error {}
/** Nobody can say what lies on the disk. It must never look as if something were missing. */
export class BackupDiskError extends Error {}

export const encryptedSize = (size: number) => MAGIC.length + SALT + size + TAG * Math.max(1, Math.ceil(size / PIECE));

const fileKey = (key: Buffer, salt: Buffer, purpose: string) =>
  Buffer.from(crypto.hkdfSync('sha256', key, salt, `dainas-backup:${purpose}`, 32));

function nonce(index: number, last: boolean): Buffer {
  const n = Buffer.alloc(12);
  n[0] = last ? 1 : 0;
  n.writeBigUInt64BE(BigInt(index), 4);
  return n;
}

/** Cuts any stream into pieces of one size and says which one is the last. */
async function* pieces(source: AsyncIterable<Buffer | string>, size: number): AsyncGenerator<{ data: Buffer; last: boolean }> {
  let held: Buffer[] = [];
  let length = 0;
  for await (const chunk of source) {
    const data = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    held.push(data);
    length += data.length;
    if (length <= size) continue;
    const all = Buffer.concat(held);
    let at = 0;
    // One full piece is always kept back, because it could be the last.
    for (; all.length - at > size; at += size) yield { data: all.subarray(at, at + size), last: false };
    held = [all.subarray(at)];
    length = all.length - at;
  }
  yield { data: Buffer.concat(held), last: true };
}

export async function* encrypt(key: Buffer, purpose: string, source: AsyncIterable<Buffer | string>): AsyncGenerator<Buffer> {
  const salt = crypto.randomBytes(SALT);
  const own = fileKey(key, salt, purpose);
  yield Buffer.concat([MAGIC, salt]);
  let index = 0;
  for await (const { data, last } of pieces(source, PIECE)) {
    const cipher = crypto.createCipheriv('aes-256-gcm', own, nonce(index, last));
    yield Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
    index += 1;
  }
}

/** Gives out only what was checked. Throws if anything was changed, or if the end is missing. */
export async function* decrypt(key: Buffer, purpose: string, source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  const damaged = () => new DamagedBackupError('This file of the backup is damaged.');
  const input = source[Symbol.asyncIterator]();
  let start = Buffer.alloc(0);
  while (start.length < MAGIC.length + SALT) {
    const next = await input.next();
    if (next.done) throw damaged();
    start = Buffer.concat([start, next.value]);
  }
  if (!start.subarray(0, MAGIC.length).equals(MAGIC)) throw damaged();
  const own = fileKey(key, start.subarray(MAGIC.length, MAGIC.length + SALT), purpose);
  async function* rest(): AsyncGenerator<Buffer> {
    yield start.subarray(MAGIC.length + SALT);
    for (let next = await input.next(); !next.done; next = await input.next()) yield next.value;
  }
  let index = 0;
  try {
    for await (const { data, last } of pieces(rest(), PIECE + TAG)) {
      if (data.length < TAG) throw damaged();
      const decipher = crypto
        .createDecipheriv('aes-256-gcm', own, nonce(index, last), { authTagLength: TAG })
        .setAuthTag(data.subarray(-TAG));
      let plain: Buffer;
      try {
        plain = Buffer.concat([decipher.update(data.subarray(0, -TAG)), decipher.final()]);
      } catch {
        throw damaged();
      }
      yield plain;
      index += 1;
    }
  } finally {
    await input.return?.(); // Closes the file, also after damage
  }
}

// ── Recovery key: six groups of four, the last one is a check ──

const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
const RANDOM_LETTERS = 20;

function checkGroup(letters: string): string {
  const digest = crypto.createHash('sha256').update(`dainas-recovery-key:${letters}`).digest();
  return Array.from({ length: 4 }, (_, i) => ALPHABET[digest.readUInt32BE(i * 4) % ALPHABET.length]).join('');
}

export function newRecoveryKey(): string {
  const letters = Array.from({ length: RANDOM_LETTERS }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
  return (letters + checkGroup(letters)).match(/.{4}/g)!.join('-');
}

/** Accepts small letters, spaces and missing dashes. Says at once when it was mistyped. */
export function readRecoveryKey(typed: string): string {
  const letters = typed.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (letters.length !== RANDOM_LETTERS + 4 || checkGroup(letters.slice(0, RANDOM_LETTERS)) !== letters.slice(RANDOM_LETTERS)) {
    throw new WrongKeyError('This is not a recovery key. It has six groups of four letters and digits; check for a typing mistake.');
  }
  return letters.match(/.{4}/g)!.join('-');
}

/** Slow on purpose: it adds work for whoever wants to try keys. */
export function masterKey(recoveryKey: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(readRecoveryKey(recoveryKey), 'dainas-backup-v1', 32, { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key)
    );
  });
}

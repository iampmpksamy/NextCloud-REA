import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config';
import type { Queryable } from '../database/database.service';
import { fail } from './errors';
import { syncDirectory } from './sync-directory';

export const SERVER_KEY_FILE = 'server-key';
export const SERVER_KEY_SETTING = 'server_key_id';
const VERSION = 'v1';

/** Tells keys apart without revealing anything about them. */
export const serverKeyId = (key: Buffer) =>
  crypto.createHash('sha256').update('dainas-server-key-id').update(key).digest('hex').slice(0, 16);

export class DamagedKeyError extends Error {}

/** Undefined if there is no key. A damaged one is an error, never replaced silently. */
export async function readServerKey(dataDir: string): Promise<Buffer | undefined> {
  const file = path.join(dataDir, SERVER_KEY_FILE);
  const text = await fs.readFile(file, 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return undefined;
    throw err;
  });
  if (text === undefined) return undefined;
  if (!/^[0-9a-f]{64}\s*$/.test(text)) throw new DamagedKeyError(`FATAL: ${file} is damaged. Put the right file back.`);
  return Buffer.from(text.trim(), 'hex');
}

/**
 * Protects secrets that the server must be able to read again: authenticator secrets, the password of
 * the mail server. The key lies in the data folder, so a stolen database alone does not reveal them.
 */
@Injectable()
export class ServerKey {
  private sealKey: Buffer | null = null;
  private macKey: Buffer | null = null;
  private id = '';

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async start(databaseKeyId: string | null, saveKeyId: (id: string) => Promise<void>): Promise<void> {
    let key = await readServerKey(this.config.dataDir);
    if (databaseKeyId && (!key || serverKeyId(key) !== databaseKeyId)) {
      throw new Error(
        `FATAL: ${path.join(this.config.dataDir, SERVER_KEY_FILE)} is ${key ? 'not the key of this database' : 'missing'}. ` +
          'Put the right file back. If it is lost for good, see "maintenance.js new-server-key". Nothing was changed.'
      );
    }
    if (!key) {
      key = crypto.randomBytes(32);
      const file = path.join(this.config.dataDir, SERVER_KEY_FILE);
      await fs.writeFile(`${file}.part`, `${key.toString('hex')}\n`, { mode: 0o600, flush: true });
      await fs.rename(`${file}.part`, file);
      await syncDirectory(this.config.dataDir);
    }
    if (!databaseKeyId) await saveKeyId(serverKeyId(key));
    this.id = serverKeyId(key);
    const derive = (use: string) => Buffer.from(crypto.hkdfSync('sha256', key, '', `dainas:${use}`, 32));
    this.sealKey = derive('seal');
    this.macKey = derive('mac');
  }

  /** Before something new is protected: the key may have been given up while this process was running. */
  async assertCurrent(tx: Queryable): Promise<void> {
    const { rows } = await tx.query('SELECT value FROM settings WHERE key = $1 FOR SHARE', [SERVER_KEY_SETTING]);
    if (rows[0]?.['value'] !== this.id) {
      fail(HttpStatus.SERVICE_UNAVAILABLE, 'RESTART_NEEDED', 'The server key was replaced. The server has to be started again first.');
    }
  }

  private ready(key: Buffer | null): Buffer {
    if (!key) throw new Error('The server key is not loaded.');
    return key;
  }

  /** `purpose` names what it is and whose it is. A value copied to another place cannot be opened there. */
  seal(purpose: string, text: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.ready(this.sealKey), iv).setAAD(Buffer.from(purpose, 'utf8'));
    const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    return [VERSION, iv.toString('base64url'), body.toString('base64url')].join('.');
  }

  open(purpose: string, sealed: string): string {
    const [version, iv, body] = sealed.split('.');
    if (version !== VERSION || !iv || !body) throw new Error('This secret has an unknown form.');
    const data = Buffer.from(body, 'base64url');
    const decipher = crypto
      .createDecipheriv('aes-256-gcm', this.ready(this.sealKey), Buffer.from(iv, 'base64url'), { authTagLength: 16 })
      .setAAD(Buffer.from(purpose, 'utf8'))
      .setAuthTag(data.subarray(-16));
    return Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]).toString('utf8');
  }

  /** For short codes that people type: without the key, a stolen database does not allow guessing them. */
  mac(purpose: string, text: string): string {
    return crypto.createHmac('sha256', this.ready(this.macKey)).update(JSON.stringify([purpose, text])).digest('hex');
  }
}

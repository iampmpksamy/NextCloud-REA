import { HttpStatus } from '@nestjs/common';
import type { Database } from '../database/database.service';
import { fail } from './errors';

/** Changes whenever the server goes back to a backup. What a device knew before may be wrong then. */
export async function serverGeneration(db: Database): Promise<string> {
  const [r] = await db.query(`SELECT value FROM settings WHERE key = 'generation'`);
  return String(r!['value']);
}

export function generationChanged(): never {
  fail(HttpStatus.GONE, 'GENERATION_CHANGED', 'The server went back to a backup. Compare all files, and delete nothing on this device.');
}

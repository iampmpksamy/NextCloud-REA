import { DiskPlace, type Place } from './place';
import { S3Place } from './s3';

/** As the owner wrote it into the file .env: S3 storage, or else the disk. */
export function placeFromEnv(env: NodeJS.ProcessEnv, allowedPrivateHosts: readonly string[]): Place {
  const set = (name: string) => env[`BACKUP_S3_${name}`]?.trim() ?? '';
  if (!set('URL') && !set('BUCKET')) return new DiskPlace(env['BACKUP_FOLDER']?.trim() || '/backup');
  return new S3Place({ url: set('URL'), bucket: set('BUCKET'), folder: set('FOLDER'), region: set('REGION'), keyId: set('KEY_ID'), secret: set('SECRET') }, { allowedPrivateHosts });
}

/** The texts speak of a disk. Somebody who has none should not look for it. */
export const inWords = (kind: Place['kind'] | undefined, text: string) => (kind === 's3' ? text.replace(/(backup) disk/gi, '$1 storage') : text);

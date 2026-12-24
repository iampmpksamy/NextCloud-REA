import type { Database, Queryable } from '../../database/database.service';
import { rowsOf } from '../spaces/spaces.service';
import { KEY_SETTING, type StoredKeys, TARGET_SETTING } from './backup';
import { LIMIT_AFTER, passedAt, type RestoreTest, SCHEDULE_SETTING, type Schedule, TESTED_SETTING } from './schedule';

/** So many files that the server cannot read are reported every day, but do not stop everybody else. */
const FEW_UNREADABLE = 10;

/**
 * Whether people can rely on the backup: turned on for every day, one that ended in the last 72 hours,
 * and one on this disk that was restored completely. Damage on the backup disk counts at once.
 */
export async function backupWorks(q: Queryable | Database, now = new Date()): Promise<boolean> {
  const rows = await rowsOf(q, 'SELECT key, value FROM settings WHERE key = ANY($1::text[])', [[SCHEDULE_SETTING, KEY_SETTING, TARGET_SETTING, TESTED_SETTING]]);
  const read = <T>(key: string) => {
    const r = rows.find((x) => x['key'] === key);
    return r ? (JSON.parse(String(r['value'])) as T) : null;
  };
  if (!read<Schedule>(SCHEDULE_SETTING)?.enabled || !read<StoredKeys>(KEY_SETTING)?.current || !read(TARGET_SETTING)) return false;
  if (!passedAt(read<RestoreTest>(TESTED_SETTING))) return false;
  const good = await rowsOf(
    q,
    `SELECT 1 FROM backups WHERE files IS NOT NULL AND COALESCE(unreadable, 0) <= ${FEW_UNREADABLE} AND COALESCE(damaged, 0) = 0
       AND created_at + make_interval(secs => COALESCE(seconds, 0)) > $1 AND created_at <= $2 LIMIT 1`,
    [new Date(now.getTime() - LIMIT_AFTER), new Date(now.getTime() + 5 * 60_000)]
  );
  return good.length > 0;
}

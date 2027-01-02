import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blobFile, call, type Machine, machine, put } from '../helpers/machine';
import type { Person } from '../helpers/test-server';

const LIMIT = 1000;

describe('Without a working backup the server stores only a little', () => {
  let m: Machine;
  let tom: Person;
  beforeAll(async () => {
    m = await machine(['admin', 'tom'], { storageLimitBytes: LIMIT });
    tom = await m.server.signIn('tom');
  });
  afterAll(() => m.close());
  const ask = async () => {
    const { status, body } = await call(tom, 'post', '/uploads', { parentId: null, name: 'large.bin', size: LIMIT + 1 });
    if (status === 201) await call(tom, 'delete', `/uploads/${body.id}`).expect(204);
    else expect({ status, code: body.code }).toEqual({ status: 507, code: 'NEEDS_BACKUP' });
    const { limitBytes } = (await call(m.admin, 'get', '/admin/status').expect(200)).body;
    expect(limitBytes).toBe(status === 201 ? null : LIMIT); // The page says the same
    const setup = (await call(m.admin, 'get', '/setup/checks').expect(200)).body as { backupWorks: boolean; checks: Array<{ title: string; result: string }> };
    expect(setup.backupWorks).toBe(status === 201);
    expect(setup.checks.find((c) => c.title === 'Backup')!.result).toBe(status === 201 ? 'good' : 'warning');
    return status === 201;
  };
  const sql = (text: string) => m.server.storage.pool.query(text);
  const schedule = (enabled: boolean) => call(m.admin, 'put', '/admin/backups/settings', { enabled, hour: 2, timeZone: 'UTC' }).expect(200);
  const age = (hours: number) => sql(`UPDATE backups SET created_at = created_at - INTERVAL '${hours} hours'`);
  const problem = async () => String((await call(m.admin, 'get', '/admin/backups').expect(200)).body.problem);

  it('also after a test without a single file', async () => {
    await schedule(true);
    await m.job(m.admin, 'post', '/admin/backups');
    expect(await ask()).toBe(false);
    await schedule(false);
  });

  it('until it is planned, was made, and was restored once', async () => {
    await put(tom, 'small.txt', 'small');
    expect(await ask()).toBe(false);
    await m.job(m.admin, 'post', '/admin/backups');
    expect(await ask()).toBe(false); // Made once by hand is not every day
    await schedule(true);
    expect(await ask()).toBe(false); // Never restored
    await m.work();
    expect(await ask()).toBe(true);
    await schedule(false);
    expect(await ask()).toBe(false);
    await schedule(true);
    expect(await ask()).toBe(true);
  });

  it('and again when none came for three days', async () => {
    await age(71);
    expect(await ask()).toBe(true); // One bad night, and a slow one after it, are only a warning
    await age(2);
    expect(await ask()).toBe(false);
    await age(-24 * 365);
    expect(await ask()).toBe(false); // A clock that was ahead proves nothing
    await age(24 * 365 - 73);
    expect(await ask()).toBe(true);
    await age(80);
    await sql(`UPDATE backups SET seconds = 10 * 3600`); // It counts from its end
    expect(await ask()).toBe(true);
    await sql(`UPDATE backups SET seconds = 0`);
    await age(-80);
    expect(await ask()).toBe(true);
    for (const [change, works] of [['damaged = 1', false], ['damaged = 0, unreadable = 11', false], ['unreadable = 10', true], ['unreadable = 0', true]] as const) {
      await sql(`UPDATE backups SET ${change}`);
      expect(await ask(), change).toBe(works); // A few bad files of one person do not stop the others
    }
    await sql(`UPDATE settings SET value = jsonb_set(value::jsonb, '{ok}', 'false')::text WHERE key = 'restore_tested'`);
    expect(await ask()).toBe(true); // Told as a problem, but one that passed before still counts
    await sql(`UPDATE settings SET value = jsonb_set(value::jsonb, '{ok}', 'true')::text WHERE key = 'restore_tested'`);
  });

  it('while everything that is there can still be used, and the reason is told', async () => {
    const big = await put(tom, 'big.txt', 'x'.repeat(LIMIT + 1));
    expect(await problem()).not.toContain('takes only a few new files');
    await age(73);
    await sql(`UPDATE settings SET value = jsonb_set(value::jsonb, '{since}', to_jsonb((NOW() - INTERVAL '3 days')::text))::text WHERE key = 'backup_schedule'`);
    expect(await problem()).toContain('takes only a few new files');
    await call(tom, 'get', `/files/${big.id}/content`).expect(200);
    await call(tom, 'patch', `/files/${big.id}`, { name: 'renamed.txt' }).expect(200);
    await call(tom, 'post', '/uploads', { parentId: null, name: 'tiny.txt', size: 1 }).expect(507);
    await m.job(m.admin, 'post', '/admin/backups');
    await put(tom, 'tiny.txt', 'y');
  });

  it('and says why, names a broken file, and lets its owner repair it', async () => {
    await age(73);
    await schedule(false);
    await schedule(true); // No warning about two days yet, but the limit is there
    expect(await problem()).toContain('takes only a few new files');
    await m.job(m.admin, 'post', '/admin/backups');
    expect(await problem()).toBe('null');
    const broken = await put(tom, 'broken.txt', 'soon broken');
    await fs.writeFile(blobFile(m, 'soon broken'), 'SOON broken');
    await age(73);
    await m.job(m.admin, 'post', '/admin/backups');
    expect((await sql(`SELECT target FROM audit_events WHERE action = 'backup.unreadable'`)).rows).toEqual([{ target: 'tom: broken.txt' }]);
    expect(await ask()).toBe(true);
    await put(tom, 'broken.txt', 'soon broken', { replaces: broken.versionId });
    await age(1); // The time of a backup has whole seconds, and two within one have no order
    await m.job(m.admin, 'post', '/admin/backups');
    expect(await problem()).toBe('null');
  });

  it('until a new backup disk has proved itself too', async () => {
    const id = () => sql(`SELECT value::jsonb->>'id' AS value FROM settings WHERE key = 'backup_target'`);
    const before = (await id()).rows[0];
    await m.job(m.admin, 'post', '/admin/backups/disk');
    expect((await id()).rows[0]).toEqual(before);
    expect(await ask()).toBe(true); // The same one again
    for (const f of await fs.readdir(m.disk)) await fs.rm(path.join(m.disk, f), { recursive: true });
    await call(m.admin, 'post', '/admin/backups/disk').expect(202);
    await m.worker.step();
    expect(await ask()).toBe(false);
    await m.job(m.admin, 'post', '/admin/backups');
    expect(await ask()).toBe(true); // Tested by itself, although the last test was only a moment ago
  });
});

import fs from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Lifecycle } from '../../apps/api/src/app.module';
import { SCHEMA } from '../../apps/api/src/modules/backup/sides';
import { blobFile, call, machine, type Machine, names, newest, put, text } from '../helpers/machine';
import { type Person } from '../helpers/test-server';

describe('Going back does not', () => {
  let m: Machine;
  let tom: Person;
  let lena: Person;
  let serverName = '';
  const sql = (text: string, values: unknown[] = []) => m.server.storage.pool.query(text, values).then((r) => r.rows);
  const again = async () => {
    m.admin = await m.server.signIn('admin');
    tom = await m.server.signIn('tom');
    lena = await m.server.signIn('lena');
  };
  const backUp = async () => {
    expect(await m.job(m.admin, 'post', '/admin/backups')).toMatchObject({ state: 'done' });
    return newest(m);
  };
  const copyOf = async (name: string) => {
    expect(await m.job(m.admin, 'post', '/admin/restores', { name })).toMatchObject({ state: 'done' });
    const { body } = await call(m.admin, 'get', '/admin/restores/copy').expect(200);
    serverName = body.serverName;
    return body;
  };
  const promote = async (side: 'copy' | 'replaced') => {
    expect(await m.job(m.admin, 'post', `/admin/restores/${side}/promote`, { confirm: serverName })).toMatchObject({ state: 'done', error: null });
    await again();
  };
  const forget = (side: 'copy' | 'replaced') => m.job(m.admin, 'delete', `/admin/restores/${side}`);
  const workspace = async (p: Person, name: string) => String((await call(p, 'post', '/workspaces', { name, kind: 'business' }).expect(201)).body.id);
  const purge = async (p: Person, id: string) => {
    await call(p, 'delete', `/files/${id}`).expect(204);
    await call(p, 'delete', `/trash/${id}`).expect(200);
  };

  beforeAll(async () => {
    m = await machine(['admin', 'tom', 'lena']);
    await again();
  });
  afterAll(() => m.close());
  // A test that failed must not take the others with it
  afterEach(async ({ task }) => {
    if (task.result?.state !== 'fail') return;
    const rows = await sql(`SELECT key FROM settings WHERE key IN ('restored_copy', 'replaced_server')`);
    for (const { key } of rows) await forget(key === 'restored_copy' ? 'copy' : 'replaced');
  });

  it('bring back an owner who was removed before the workspace was deleted', async () => {
    const plan = await workspace(tom, 'Plan');
    await call(tom, 'post', `/workspaces/${plan}/members`, { username: 'lena', role: 'owner' }).expect(201);
    const { id } = await put(tom, 's.txt', 'secret', { spaceId: plan });
    const name = await backUp();
    await call(tom, 'delete', `/workspaces/${plan}/members/${lena.id}`).expect(204);
    await purge(tom, id);
    await call(tom, 'delete', `/workspaces/${plan}`).expect(204);
    expect((await copyOf(name)).consequences.workspaces).toEqual([{ name: 'Plan', owners: ['tom'] }]);
    await promote('copy');
    await call(lena, 'get', `/files?space=${plan}`).expect(404);
    expect(await names(tom, `?space=${plan}`)).toEqual(['s.txt']);
    await forget('replaced');
  });

  it('put things into the trash only to delete them for good at the next clean-up', async () => {
    const { id } = await put(tom, 'rescued.txt', 'rescued');
    await call(tom, 'delete', `/files/${id}`).expect(204);
    const name = await backUp();
    await call(tom, 'delete', `/trash/${id}`).expect(200);
    const added = await put(tom, 'trashed later.txt', 'trashed later');
    await call(tom, 'delete', `/files/${added.id}`).expect(204);
    expect((await copyOf(name)).consequences.trash).toEqual({ added: 1, returning: 1 });
    await sql(`UPDATE ${SCHEMA.copy}.nodes SET trashed_at = trashed_at - INTERVAL '31 days' WHERE trashed_at IS NOT NULL`);
    await promote('copy');
    await m.server.app.get(Lifecycle).tidy();
    await call(tom, 'post', `/trash/${id}/restore`).expect(200);
    expect(await text(tom, id)).toBe('rescued');
    await forget('replaced');
  });

  it('show files to people who joined since without a warning', async () => {
    const pay = await workspace(tom, 'Pay');
    const { id } = await put(tom, 'salaries.txt', 'salaries', { spaceId: pay });
    const name = await backUp();
    await purge(tom, id);
    await call(tom, 'post', `/workspaces/${pay}/members`, { username: 'lena', role: 'member' }).expect(201);
    expect((await copyOf(name)).consequences.newReaders).toEqual([{ space: 'Pay', files: 1, people: ['lena'] }]);
    await forget('copy');

    // Earlier content of a file that is still there, and what comes back in the trash
    const plans = await workspace(tom, 'Plans');
    const kept = await put(tom, 'plan.txt', 'secret plan', { spaceId: plans });
    const binned = await put(tom, 'binned.txt', 'binned secret', { spaceId: plans });
    await put(tom, 'same.txt', 'the same all the time', { spaceId: plans });
    await call(tom, 'delete', `/files/${binned.id}`).expect(204);
    const before = await backUp();
    await put(tom, 'plan.txt', 'harmless', { spaceId: plans, replaces: kept.versionId });
    await call(tom, 'delete', `/trash/${binned.id}`).expect(200);
    await call(tom, 'post', `/workspaces/${plans}/members`, { username: 'lena', role: 'member' }).expect(201);
    expect((await copyOf(before)).consequences.newReaders).toContainEqual({ space: 'Plans', files: 2, people: ['lena'] });
    await forget('copy');
  });

  it('hide repairs that were made before an interruption', async () => {
    for (const n of [1, 2, 3]) await put(tom, `r${n}.txt`, `repair ${n}`);
    const name = await backUp();
    for (const n of [1, 2, 3]) await fs.writeFile(blobFile(m, `repair ${n}`), 'ruined');
    const copies = (m.worker as unknown as { copies: { stopping: boolean; bring(...a: unknown[]): Promise<boolean> } }).copies;
    const bring = copies.bring.bind(copies);
    let done = 0;
    copies.bring = async (...a) => {
      const ok = await bring(...a);
      if ((done += 1) === 2) copies.stopping = true;
      return ok;
    };
    const count = async () => (await sql(`SELECT target FROM audit_events WHERE action = 'files.repaired'`)).reduce((sum, x) => sum + Number.parseInt(x.target, 10), 0);
    const before = await count();
    expect(await m.job(m.admin, 'post', '/admin/restores', { name })).toMatchObject({ state: 'failed' });
    copies.stopping = false;
    copies.bring = bring;
    expect((await copyOf(name)).repaired).toBe(3);
    expect((await count()) - before).toBe(3);
    await forget('copy');
  });

  it('stop the monthly test because of a leftover, or of a clock that was wrong once', async () => {
    await call(m.admin, 'put', '/admin/backups/settings', { enabled: true, hour: 2, timeZone: 'UTC' }).expect(200);
    const name = await backUp();
    await copyOf(name);
    const tests = async () => Number((await sql(`SELECT COUNT(*) AS n FROM jobs WHERE kind = 'test_copy' AND state = 'done'`))[0].n);
    const before = await tests();
    const lastYear = async () => {
      await sql(`UPDATE jobs SET created_at = NOW() + INTERVAL '1 year' WHERE kind IN ('copy', 'test_copy', 'check')`);
      await sql(`DELETE FROM settings WHERE key = 'restore_tested'`);
    };
    await lastYear();
    await m.work();
    expect(await tests()).toBe(before); // Somebody is looking at this copy
    // But after a while the page says so
    await sql(`UPDATE settings SET value = jsonb_set(value::jsonb, '{since}', to_jsonb((NOW() - INTERVAL '50 days')::text))::text WHERE key = 'backup_schedule'`);
    expect((await call(m.admin, 'get', '/admin/backups').expect(200)).body.problem).toEqual(expect.stringContaining('waits until the restored copy is deleted'));
    // Left by a worker that died after its test
    await sql(`UPDATE settings SET value = jsonb_set(value::jsonb, '{test}', 'true')::text WHERE key = 'restored_copy'`);
    await m.work();
    expect(await tests()).toBe(before + 1);
    expect((await call(m.admin, 'get', '/admin/backups').expect(200)).body).toMatchObject({ copy: null, problem: null, restoreTest: { ok: true } });
  });

  it('hold up the others for long, also with a long history and a clean-up of the database', async () => {
    await sql(`INSERT INTO audit_events (action, target, user_id) SELECT 'test.filled', repeat('x', 100), $1 FROM generate_series(1, 300000)`, [tom.id]);
    await copyOf(await newest(m));
    const { madeAt } = (await call(m.admin, 'get', '/admin/restores/copy').expect(200)).body;
    const vacuum = await m.server.storage.pool.connect();
    await vacuum.query('BEGIN');
    await vacuum.query('LOCK TABLE audit_events IN SHARE UPDATE EXCLUSIVE MODE');
    const { id } = (await call(m.admin, 'post', '/admin/restores/copy/promote', { confirm: serverName, madeAt }).expect(202)).body;
    let longest = 0;
    let on = true;
    const asking = (async () => {
      while (on) {
        const from = performance.now();
        const { status } = await tom.agent.get('/api/v1/files');
        expect([200, 401]).toContain(status);
        longest = Math.max(longest, performance.now() - from);
      }
    })();
    const working = m.work();
    // On a slow machine it takes a while until the replacement gets this far
    await expect.poll(async () => (await sql(`SELECT 1 FROM pg_locks WHERE NOT granted AND relation = 'public.audit_events'::regclass`)).length, { timeout: 40_000, interval: 50 }).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 2500));
    expect(longest).toBeLessThan(1000);
    await vacuum.query('ROLLBACK');
    vacuum.release();
    await working;
    on = false;
    await asking;
    expect(longest).toBeLessThan(3000);
    expect((await sql('SELECT state FROM jobs WHERE id = $1', [id]))[0].state).toBe('done');
    await again();
    expect(Number((await sql(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'test.filled'`))[0].n)).toBe(300000);
    const [{ ok }] = await sql(`SELECT convalidated AS ok FROM pg_constraint WHERE conname = 'audit_events_user_id_fkey' AND conrelid = 'public.audit_events'::regclass`);
    expect(ok).toBe(true);
    await promote('replaced');
    expect(Number((await sql(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'test.filled'`))[0].n)).toBe(300000);
    await sql(`DELETE FROM audit_events WHERE action = 'test.filled'`); // Or every copy after this one takes long
  }, 70_000);

  it('say "failed" when the worker ends a moment after it worked', async () => {
    await forget('replaced');
    await copyOf(await newest(m));
    const { madeAt } = (await call(m.admin, 'get', '/admin/restores/copy').expect(200)).body;
    const copies = (m.worker as unknown as { copies: { replace(...a: unknown[]): Promise<void> } }).copies;
    const replace = copies.replace.bind(copies);
    copies.replace = async (...a) => {
      await replace(...a);
      throw new Error('killed');
    };
    const { id } = (await call(m.admin, 'post', '/admin/restores/copy/promote', { confirm: serverName, madeAt }).expect(202)).body;
    await m.work();
    copies.replace = replace;
    expect((await sql('SELECT state, error FROM jobs WHERE id = $1', [id]))[0]).toEqual({ state: 'done', error: null });
  });

  it('lock out the replaced server because one of its files is gone', async () => {
    await again();
    await forget('replaced');
    const before = await names(tom);
    await put(tom, 'one.txt', 'one');
    const name = await backUp();
    const later = await put(tom, 'later.txt', 'later');
    await put(tom, 'fine.txt', 'fine');
    await copyOf(name);
    await promote('copy');
    await fs.rm(blobFile(m, 'later'));
    await promote('replaced');
    expect(await names(tom)).toEqual([...before, 'fine.txt', 'later.txt', 'one.txt'].sort());
    const { rows } = await m.server.storage.pool.query(`SELECT target FROM audit_events WHERE action = 'server.replaced' ORDER BY id DESC LIMIT 1`);
    expect(rows[0].target).toContain('1 files missing');
    await purge(tom, later.id);
    await forget('replaced');
  });
});

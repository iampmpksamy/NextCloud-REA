/**
 * Runs the real Docker Compose project, kills it at bad moments and checks that nothing is lost.
 *   node tests/stack/crash.mjs crash|rescue|backup|replace [--no-build]
 * crash:  killed while files arrive and while they are saved, database gone, everything started again.
 * rescue: every instruction of docs/INSTALL.md for bad days.
 * backup: backup while files are saved, machine lost, everything back onto an empty one.
 * replace: the database or the worker killed while a restored copy replaces the server.
 * The parts can run at the same time.
 * Uses its own project name, volumes and port, and removes all of them at the end.
 * STACK_SUBNET: a free subnet, needed only where Docker has no address pool left, e.g. 10.213.78.0/28
 */
import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const part = process.argv[2];
const PORTS = { crash: '14210', rescue: '14211', backup: '14212', replace: '14213' };
if (!PORTS[part]) throw new Error('Usage: node tests/stack/crash.mjs crash|rescue|backup|replace [--no-build]');
const project = `dainas-stack-test-${part}`;
const port = process.env.STACK_PORT ?? PORTS[part];
const base = `http://localhost:${port}/api/v1`;
const CHUNK = 32 * 1024 * 1024;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-stack-'));
const run = promisify(execFile);

fs.writeFileSync(
  path.join(tmp, 'env'),
  `POSTGRES_PASSWORD='${`${crypto.randomBytes(24).toString('base64')}/#%41`}'\nWEB_ORIGIN=http://localhost:${port}\nWEB_PORT=${port}\nBACKUP_DISK=${tmp}/disk\n`,
  { mode: 0o600 }
);
fs.mkdirSync(path.join(tmp, 'disk'));
const subnet = process.env.STACK_SUBNET;
fs.writeFileSync(
  path.join(tmp, 'net.yml'),
  subnet ? `networks:\n  dainas:\n    ipam:\n      config:\n        - subnet: ${subnet}\n` : 'services: {}\n'
);
const composeArgs = (...args) => [
  'compose', '-p', project, '--env-file', `${tmp}/env`, '-f', 'docker-compose.yml', '-f', `${tmp}/net.yml`,
  ...(['backup', 'replace'].includes(part) ? ['-f', 'infrastructure/docker/backup.yml'] : []), ...args
];
const compose = (...args) =>
  execFileSync('docker', composeArgs(...args), { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
const kill = (service) => run('docker', ['kill', '-s', 'KILL', `${project}-${service}-1`]);
// The logger colours its lines.
const apiLog = () => compose('logs', '--no-color', 'api').replace(/\u001b\[[0-9;]*m/g, '');

let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
  if (!ok) failed += 1;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

async function call(method, url, { body, as = {}, timeout = 60_000 } = {}) {
  const raw = Buffer.isBuffer(body);
  const headers = { ...as, ...(body ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' } : {}) };
  const res = await fetch(base + url, {
    method,
    headers,
    body: body && !raw ? JSON.stringify(body) : body,
    signal: AbortSignal.timeout(timeout)
  });
  const text = await res.text();
  let json = text;
  try {
    json = JSON.parse(text);
  } catch {
    // nginx answers in HTML while the API is away
  }
  return { status: res.status, json, headers: res.headers };
}
async function until(what, probe, seconds = 60) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(250)) {
    if (await probe().catch(() => false)) return true;
  }
  check(false, `${what} within ${seconds} s`);
  return false;
}
const healthy = () => call('GET', '/health', { timeout: 2000 }).then((r) => r.status === 200);

async function connect(owner, kind, name) {
  const { json: login } = await call('POST', '/devices/login', { body: { kind, name } });
  await call('POST', `/devices/login/${login.userCode}/approve`, { as: owner });
  const { json } = await call('POST', '/devices/login/poll', { body: { pollToken: login.pollToken } });
  return { Authorization: `Bearer ${json.deviceToken}` };
}
async function begin(as, name, data, replaces) {
  return (await call('POST', '/uploads', { as, body: { parentId: null, name, size: data.length, ...(replaces ? { replaces } : {}) } })).json;
}
async function send(as, id, data) {
  let { json: state } = await call('GET', `/uploads/${id}`, { as });
  while (state.received < data.length) {
    const part = data.subarray(state.received, state.received + CHUNK);
    const res = await call('PUT', `/uploads/${id}?offset=${state.received}`, { as, body: part });
    if (res.status !== 200) throw new Error(`Chunk refused: ${res.status} ${JSON.stringify(res.json)}`);
    state = res.json;
  }
}
const complete = (as, id, data) => call('POST', `/uploads/${id}/complete`, { as, body: { sha256: sha256(data) } });
async function download(as, id) {
  const res = await fetch(`${base}/files/${id}/content`, { headers: as, signal: AbortSignal.timeout(60_000) });
  return sha256(Buffer.from(await res.arrayBuffer()));
}

/** Compares every row with the disk, inside the containers. */
function audit() {
  const rows = compose('exec', '-T', 'postgres', 'psql', '-U', 'dainas', '-d', 'dainas', '-Atc', 'SELECT DISTINCT blob_hash FROM versions')
    .split('\n')
    .filter(Boolean);
  const disk = compose('exec', '-T', 'api', 'sh', '-c', 'find /data/blobs -type f -exec sha256sum {} +')
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split(/\s+/));
  const damaged = disk.filter(([hash, file]) => path.basename(file) !== hash);
  const present = new Set(disk.map(([, file]) => path.basename(file)));
  const missing = rows.filter((hash) => !present.has(hash));
  check(!damaged.length && !missing.length, `every stored file matches its checksum (${disk.length} on disk, ${rows.length} in use)`);
  return disk.length - rows.length;
}

async function main() {
  compose('down', '-v'); // What an interrupted run may have left
  compose('up', '-d', ...(process.argv.includes('--no-build') ? [] : ['--build']));
  if (!(await until('first start', healthy, 120))) return;

  const code = /Setup code: (\S+)/.exec(apiLog())?.[1];
  const setup = await call('POST', '/setup', {
    body: { code, username: 'meera', displayName: 'Meera', password: 'correct horse battery' }
  });
  check(setup.status === 201, 'setup with the code from the log');
  const cookie = setup.headers.get('set-cookie') ?? '';
  check(/HttpOnly/.test(cookie) && /Secure/.test(cookie), 'the session cookie is HttpOnly and Secure');
  const owner = { Cookie: /dainas_sid=[^;]+/.exec(cookie)?.[0] ?? '', 'X-CSRF-Token': setup.json.csrfToken };
  const [pc, laptop] = [await connect(owner, 'windows', 'OFFICE-PC'), await connect(owner, 'linux', 'laptop')];

  await { crash: () => crashes(pc, laptop), rescue: () => rescues(owner, pc), backup: () => backups(owner, pc), replace: () => replacements(owner, pc) }[part]();

  const page = await fetch(`http://localhost:${port}/`);
  check(Boolean(page.headers.get('content-security-policy')), 'pages carry the content security policy');
  check((await call('GET', '/docs')).status === 404, 'the API documentation is off');
}

async function crashes(pc, laptop) {
  // 1. Killed while bytes arrive
  const big = crypto.randomBytes(100_000_000);
  const upload = await begin(pc, 'big.bin', big);
  await call('PUT', `/uploads/${upload.id}?offset=0`, { as: pc, body: big.subarray(0, CHUNK) });
  // Half of the chunk is sent, the rest never: so the server is killed while it is receiving, however fast the machine is
  const cut = new Promise((resolve) => {
    const req = http.request(
      `${base}/uploads/${upload.id}?offset=${CHUNK}`,
      { method: 'PUT', headers: { ...pc, 'Content-Type': 'application/octet-stream', 'Content-Length': CHUNK } },
      (res) => resolve({ status: res.statusCode })
    );
    req.on('error', () => resolve({ status: 0 }));
    req.write(big.subarray(CHUNK, CHUNK + CHUNK / 2));
  });
  const arrived = () => Number(compose('exec', '-T', 'api', 'stat', '-c', '%s', `/data/uploads/${upload.id}`));
  await until('half of the chunk arrives', async () => arrived() > CHUNK + CHUNK / 4);
  await kill('api');
  check((await cut).status !== 200, 'the chunk was interrupted by the crash');
  compose('up', '-d', '--no-build');
  await until('return after a crash', healthy);
  const kept = (await call('GET', `/uploads/${upload.id}`, { as: pc })).json.received;
  check(kept >= CHUNK && kept < big.length, `the finished part of the upload was kept (${Math.round(kept / 1e6)} MB)`);
  await send(pc, upload.id, big);
  const first = await complete(pc, upload.id, big);
  check(first.status === 200 && first.json.sha256 === sha256(big), 'the upload continues and ends with the right checksum');

  // 2. Killed at different moments while a new version is being finished
  let current = first.json;
  let content = big;
  const outcomes = [];
  const size = 60_000_000;
  // Aim around the moment of saving: measure how long finishing takes here, and how long a kill takes to land.
  const probe = crypto.randomBytes(size);
  const probeId = (await begin(pc, 'probe.bin', probe)).id;
  await send(pc, probeId, probe);
  let from = performance.now();
  await complete(pc, probeId, probe);
  const finishing = performance.now() - from;
  from = performance.now();
  await run('docker', ['kill', '-s', 'CONT', `${project}-postgres-1`]); // A signal without effect
  const landing = performance.now() - from;
  const delays = [0.1, 0.4, 0.7, 0.85, 0.95, 1, 1.1, 1.4].map((part) => Math.max(0, Math.round(part * finishing - landing)));
  console.log(`     finishing takes ${Math.round(finishing)} ms, a kill lands after ${Math.round(landing)} ms`);
  for (const delay of delays) {
    const next = crypto.randomBytes(size);
    const id = (await begin(pc, 'big.bin', next, current.versionId)).id;
    await send(pc, id, next);
    const answer = complete(pc, id, next).catch(() => ({ status: 0 }));
    await sleep(delay);
    await kill('api');
    const { status } = await answer;
    compose('up', '-d', '--no-build');
    if (!(await until('return after a crash', healthy))) return;
    const now = (await call('GET', `/files/${current.id}`, { as: pc })).json;
    const isNew = now.sha256 === sha256(next);
    if (!isNew && now.sha256 !== sha256(content)) check(false, `after ${delay} ms the file is neither the old nor the new version`);
    if (status === 200 && !isNew) check(false, `after ${delay} ms a confirmed version was lost`);
    if (isNew) content = next;
    current = now;
    outcomes.push(`${delay} ms ${isNew ? 'new' : 'old'}${status === 200 ? ' confirmed' : ''}`);
    if ((await download(laptop, now.id)) !== now.sha256) check(false, `after ${delay} ms the download is damaged`);
  }
  console.log(`     ${outcomes.join(', ')}`);
  check(outcomes.length === delays.length, `${delays.length} crashes while finishing: always the old or the new version, never a mixture`);
  check(outcomes.some((o) => o.includes('old')) && outcomes.some((o) => o.includes('new')), 'the crashes hit both before and after the decisive moment');
  audit();

  // 3. The database is killed while several people write
  const small = Array.from({ length: 80 }, (_, i) => ({ name: `note-${i}.txt`, data: crypto.randomBytes(50_000 + i) }));
  const confirmed = [];
  let killed;
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let next = small.pop(); next; next = small.pop()) {
        try {
          const u = await begin(pc, next.name, next.data);
          await send(pc, u.id, next.data);
          const { status, json } = await complete(pc, u.id, next.data);
          if (status === 200) confirmed.push(json);
          if (confirmed.length >= 20) killed ??= kill('postgres');
        } catch {
          // Refused while the database is away
        }
      }
    })
  );
  await killed;
  const during = await call('GET', '/files', { as: pc });
  check(during.status === 503 && during.json.code === 'DATABASE_UNAVAILABLE', `a clear answer while the database is away (${during.status} ${during.json.code})`);
  if (during.status !== 503) console.log(apiLog().split('\n').filter((l) => /ERROR/.test(l)).slice(-3).join('\n'));
  compose('up', '-d', '--no-build');
  check(confirmed.length >= 20 && confirmed.length < 80, 'the database went away in the middle of the work');
  await until('return after losing the database', () => call('GET', '/files', { as: pc }).then((r) => r.status === 200));
  const items = (await call('GET', '/files', { as: pc })).json.items;
  check(confirmed.every((c) => items.some((i) => i.id === c.id && i.sha256 === c.sha256)), `every confirmed file exists (${confirmed.length} of 80 were confirmed)`);
  audit();

  // 4. Everything removed and started again; only the volumes stay
  compose('down');
  compose('up', '-d', '--no-build');
  await until('fresh start on the old volumes', healthy, 90);
  check((await download(laptop, current.id)) === sha256(content), 'files and signed-in devices survive a new installation of the containers');
  check(!/Setup code/.test(apiLog()), 'no new setup code once an administrator exists');
  const seen = new Map();
  for (let since = 0, more = true; more; ) {
    const page = (await call('GET', `/sync/changes?since=${since}`, { as: laptop })).json;
    page.changes.forEach((c) => seen.set(c.id, c));
    [since, more] = [page.cursor, page.hasMore];
  }
  check(seen.get(current.id)?.sha256 === sha256(content) && seen.size === items.length, 'a second device learns the same state');

}

/** The restore drill of the plan: only the backup disk and the recovery key survive. */
async function backups(owner, pc) {
  const tool = (how, ...args) => compose(...(how === 'exec' ? ['exec', '-T'] : ['run', '--rm', '-T']), 'worker', 'node', 'apps/api/dist/backup.js', ...args);
  const refused = (work) => { try { work(); return ''; } catch (err) { return String(err.stderr); } };
  // Inside the data volume, because where the temporary folder lies differs from machine to machine
  check(/same disk/.test(refused(() => compose('exec', '-T', '-e', 'BACKUP_FOLDER=/data/uploads', 'worker', 'node', 'apps/api/dist/backup.js', 'use-disk'))), 'a folder on the disk of the server is refused as backup disk');
  tool('exec', 'use-disk', '--same-disk');
  const recovery = /^ {2}(([A-Z0-9]{4}-){5}[A-Z0-9]{4})$/m.exec(tool('exec', 'new-key'))[1];
  check(/confirm that you have saved/.test(refused(() => tool('exec', 'create'))), 'no backup before the key is confirmed');
  tool('exec', 'confirm-key', recovery.slice(-4));

  // Something to copy, then people go on working during the backup
  for (let i = 0; i < 6; i += 1) {
    const data = crypto.randomBytes(40_000_000);
    const u = await begin(pc, `film-${i}.bin`, data);
    await send(pc, u.id, data);
    await complete(pc, u.id, data);
  }
  let working = true;
  let saved = 0;
  const work = Promise.all(Array.from({ length: 4 }, async (_, w) => {
    for (let i = 0; working; i += 1) {
      const data = crypto.randomBytes(20_000 + i);
      const u = await begin(pc, `note-${w}-${i}.txt`, data);
      await send(pc, u.id, data);
      const file = (await complete(pc, u.id, data)).json;
      saved += 1;
      if (i % 3 === 0) { // Deleted for good in the middle of it
        await call('DELETE', `/files/${file.id}`, { as: pc });
        await call('DELETE', `/trash/${file.id}`, { as: pc });
      }
    }
  }));
  await sleep(500);
  const atStart = saved;
  const { stdout } = await run('docker', composeArgs('exec', '-T', 'worker', 'node', 'apps/api/dist/backup.js', 'create'), { cwd: root });
  const during = saved - atStart;
  working = false;
  await work;
  check(/^Backup /m.test(stdout) && !/NOT COMPLETE/.test(stdout) && during > 20, `a complete backup while ${during} more files were saved: ${stdout.trim().split('\n').at(-1)}`);
  check(/, [0-4]?\d?\d new/.test(tool('exec', 'create')), 'the second backup copies only what is new');
  check(/is complete/.test(tool('exec', 'check')), 'every file of the backup was read again and compared');
  const want = new Map((await call('GET', '/files', { as: pc })).json.items.map((i) => [i.id, i.sha256]));

  // By the pages and the worker as well, also after the worker was killed in the middle of it
  const { json: job } = await call('POST', '/admin/backups', { as: owner });
  check(Boolean(job.id), 'a backup asked for in the browser');
  await until('the worker finishes it', async () => (await call('GET', `/admin/backups/jobs/${job.id}`, { as: owner })).json.state === 'done', 60);
  await call('POST', '/admin/backups', { as: owner });
  await sleep(300);
  await kill('worker');
  compose('up', '-d', '--no-build');
  await until('the worker is back and at rest', async () => {
    const { json: b } = await call('GET', '/admin/backups', { as: owner });
    return b.running === null && b.backups.length > 0;
  }, 60);
  check(/is complete/.test(tool('exec', 'check')), 'the newest backup is whole after the worker was killed');

  // The machine is lost
  compose('down', '-v');
  const from = Date.now();
  compose('up', '-d', '--wait', 'postgres');
  check(/not recovery key|not a recovery key/.test(refused(() => execFileSync('docker', composeArgs('run', '--rm', '-T', '-e', 'RECOVERY_KEY=AAAA-BBBB-CCCC-DDDD-EEEE-FFFF', '--no-deps', 'worker', 'node', 'apps/api/dist/backup.js', 'restore'), { cwd: root, stdio: 'pipe', encoding: 'utf8' }))), 'a wrong key restores nothing');
  const said = execFileSync('docker', composeArgs('run', '--rm', '-T', '--no-deps', 'worker', 'node', 'apps/api/dist/backup.js', 'restore'), { cwd: root, input: `${recovery}\n`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  compose('up', '-d', '--no-build');
  await until('start of the restored server', healthy, 90);
  const seconds = Math.round((Date.now() - from) / 1000);
  check(/Restored \d+ files/.test(said), `${/Restored [^,]+/.exec(said)?.[0]}, running again after ${seconds} s`);
  check((await call('GET', '/files', { as: pc })).status === 401, 'an old device stays out');
  check((await call('POST', '/auth/login', { body: { username: 'meera', password: 'correct horse battery' } })).status === 503, 'nobody signs in before the server is opened');
  const newCode = /Setup code: (\S+)/.exec(apiLog())?.[1];
  check((await call('POST', '/setup', { body: { code: newCode, username: 'thief', displayName: 'T', password: 'a long password' } })).status === 409, 'and nobody can set it up as a new one');
  const maintain = (...args) => compose('exec', '-T', 'api', 'node', 'apps/api/dist/maintenance.js', ...args);
  check(/ADMINISTRATOR +meera/.test(maintain('open-server')), 'the owner sees who has access');
  const fresh = /New password for meera: (\S+)/.exec(maintain('open-server', 'meera'))[1];
  const step = (await call('POST', '/auth/login', { body: { username: 'meera', password: fresh } })).json.firstPassword;
  const own = await call('POST', '/auth/first-password', { body: { token: step.ticket, password: 'after the restore' } });
  const again = { Cookie: /dainas_sid=[^;]+/.exec(own.headers.get('set-cookie') ?? '')?.[0] ?? '' };
  const have = (await call('GET', '/files', { as: again })).json.items;
  let wrong = 0;
  for (const i of have) if (want.get(i.id) !== i.sha256 || (await download(again, i.id)) !== i.sha256) wrong += 1;
  check(have.length === want.size && have.length > 20 && !wrong, `all ${have.length} files are back, each compared with its checksum`);
}

async function replacements(owner, pc) {
  const tool = (...args) => compose('exec', '-T', 'worker', 'node', 'apps/api/dist/backup.js', ...args);
  const sql = (text) => compose('exec', '-T', 'postgres', 'psql', '-U', 'dainas', '-d', 'dainas', '-Atc', text).trim();
  let me = owner;
  const signIn = async () => {
    for (;;) {
      const res = await call('POST', '/auth/login', { body: { username: 'meera', password: 'correct horse battery' } });
      if (res.status === 200) return (me = { Cookie: /dainas_sid=[^;]+/.exec(res.headers.get('set-cookie') ?? '')[0], 'X-CSRF-Token': res.json.csrfToken });
      await sleep(2000); // Starting, or asked too often
    }
  };
  const finish = async (id) => {
    let job;
    await until('the worker finishes', async () => !['queued', 'running'].includes((job = (await call('GET', `/admin/backups/jobs/${id}`, { as: me })).json).state), 60);
    return job;
  };
  const save = async (name) => {
    const data = crypto.randomBytes(300_000);
    const u = await begin(pc, name, data);
    await send(pc, u.id, data);
    return (await complete(pc, u.id, data)).json;
  };
  const state = async () => (await call('GET', '/files', { as: me })).json.items.map((i) => `${i.id} ${i.sha256}`).sort().join();

  tool('use-disk', '--same-disk');
  tool('confirm-key', /^ {2}(([A-Z0-9]{4}-){5}[A-Z0-9]{4})$/m.exec(tool('new-key'))[1].slice(-4));
  const files = [];
  for (let i = 0; i < 8; i += 1) files.push(await save(`first-${i}.bin`));
  const backedUp = await state();
  const { json: job } = await call('POST', '/admin/backups', { as: me });
  await finish(job.id);
  for (const f of files.slice(0, 3)) {
    await call('DELETE', `/files/${f.id}`, { as: pc });
    await call('DELETE', `/trash/${f.id}`, { as: pc });
  }
  for (let i = 0; i < 5; i += 1) await save(`later-${i}.bin`);
  const later = await state();
  const name = (await call('GET', '/admin/backups', { as: me })).json.backups[0].name;

  // Killed while the copy is made: the same restore goes on
  const first = (await call('POST', '/admin/restores', { as: me, body: { name } })).json;
  await until('the worker begins', async () => (await call('GET', `/admin/backups/jobs/${first.id}`, { as: me })).json.state !== 'queued', 20);
  await kill('worker');
  compose('up', '-d', '--no-build');
  const ended = await finish(first.id);
  if (ended.state === 'failed') await finish((await call('POST', '/admin/restores', { as: me, body: { name } })).json.id);
  const copy = (await call('GET', '/admin/restores/copy', { as: me })).json;
  check(copy.state === 'ready' && copy.files === 8 && copy.consequences.changes === 5 && copy.consequences.returning === 3, `a copy beside the server, after the worker was killed (${ended.state})`);
  check((await state()) === later, 'the server did not change');

  // A long history makes the decisive moment long enough to be hit
  sql(`INSERT INTO audit_events (action, target) SELECT 'test.filled', repeat('x', 100) FROM generate_series(1, 150000)`);
  const outcomes = [];
  let now = later;
  let side = 'copy';
  for (const [i, wait] of [0, 250, 500, 800, 1100, 1500, 2000, 4500].entries()) {
    const { madeAt } = (await call('GET', `/admin/restores/${side}`, { as: me })).json;
    const asked = await call('POST', `/admin/restores/${side}/promote`, { as: me, body: { confirm: `localhost:${port}`, madeAt } });
    if (asked.status !== 202) return check(false, `asked for the replacement: ${asked.status} ${JSON.stringify(asked.json)}`);
    // Counted from the moment when the worker takes the job
    const running = `SELECT state FROM jobs WHERE id = '${asked.json.id}'`;
    for (const end = Date.now() + 15_000; Date.now() < end && sql(running) === 'queued'; );
    await sleep(wait);
    const victim = i % 3 === 2 ? 'worker' : 'postgres';
    await kill(victim);
    compose('up', '-d', '--no-build');
    if (!(await until('return after a crash', healthy, 90))) return;
    await signIn();
    // A killed worker leaves the job; the next one notes that it was interrupted
    await finish(asked.json.id);
    const after = await state();
    if (after !== backedUp && after !== later) return check(false, `after ${wait} ms the files are neither the old nor the new state`);
    const changed = after !== now;
    const overview = (await call('GET', '/admin/backups', { as: me })).json;
    if (changed) side = 'replaced';
    if ((side === 'replaced') !== (overview.replaced?.state === 'ready') || (side === 'copy') !== (overview.copy?.state === 'ready')) return check(false, `after ${wait} ms the kept state is not described rightly`);
    if (sql(`SELECT COUNT(*) FROM pg_namespace WHERE nspname = 'leaving_server'`) !== '0') return check(false, 'half of the replacement was left');
    now = after;
    outcomes.push(`${victim} after ${wait} ms: ${changed ? 'replaced' : 'unchanged'}`);
  }
  console.log(`     ${outcomes.join(', ')}`);
  check(outcomes.length === 8, '8 crashes while the server was replaced: always the whole old or the whole new state');
  check(outcomes.some((o) => o.endsWith('unchanged')) && outcomes.some((o) => o.endsWith('replaced')), 'the crashes hit both before and after the decisive moment');
  audit();
  let wrong = 0;
  for (const i of (await call('GET', '/files', { as: me })).json.items) if ((await download(me, i.id)) !== i.sha256) wrong += 1;
  check(!wrong, 'every file can be read');
}

async function rescues(owner, pc) {
  const content = crypto.randomBytes(20_000_000);
  const upload = await begin(pc, 'big.bin', content);
  await send(pc, upload.id, content);
  const current = (await complete(pc, upload.id, content)).json;

  // The only administrator turned on a second factor and lost everything
  const setupFactor = (await call('POST', '/account/second-factor', { as: owner })).json;
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const bits = [...setupFactor.secret].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const mac = crypto.createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)))).update(counter).digest();
  const digits = String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0');
  const on = await call('POST', '/account/second-factor/finish', { as: owner, body: { ticket: setupFactor.ticket, code: digits } });
  const login = (password) => call('POST', '/auth/login', { body: { username: 'meera', password } });
  check(on.status === 204 && (await login('correct horse battery')).json.authenticated === false, 'the password alone no longer opens the account');
  const said = compose('exec', '-T', 'api', 'node', 'apps/api/dist/maintenance.js', 'reset-account', 'meera');
  const fresh = /New password for meera: (\S+)/.exec(said)?.[1];
  check(Boolean(fresh) && (await login('correct horse battery')).status === 401 && Boolean((await login(fresh)).json.firstPassword), 'the reset command lets the only administrator back in');
  const rights = compose('exec', '-T', 'api', 'stat', '-c', '%a', '/data/server-key').trim();
  check(rights === '600', `only the server can read its key (${rights})`);

  // 5. The key file is lost for good, as docs/INSTALL.md describes it
  compose('exec', '-T', 'api', 'rm', '/data/server-key');
  compose('restart', 'api');
  check(await until('the server refuses without its key', async () => /server-key is missing/.test(apiLog()), 60), 'without its key the server refuses to start');
  compose('stop', 'api');
  const replaced = compose('run', '--rm', '-T', 'api', 'node', 'apps/api/dist/maintenance.js', 'new-server-key');
  compose('up', '-d', '--no-build');
  await until('start with a new key', healthy, 90);
  const own = await call('POST', '/auth/first-password', { body: { token: (await login(fresh)).json.firstPassword.ticket, password: 'chosen by meera' } });
  const inside = (res) => ({ Cookie: /dainas_sid=[^;]+/.exec(res.headers.get('set-cookie') ?? '')?.[0] ?? '', 'X-CSRF-Token': res.json?.csrfToken ?? '' });
  const before = inside(own);
  check(/next start makes a new key/.test(replaced) && (await call('GET', '/files', { as: before })).status === 200, 'the command for a lost key brings the server back');

  // 6. Back to the state before an upgrade, as docs/INSTALL.md describes it
  const written = compose('exec', '-T', 'api', 'node', '-e',
    `const { Pool } = require('pg'); const { writeSnapshot } = require('./apps/api/dist/database/snapshot.js');
     (async () => { const pool = new Pool(); const c = await pool.connect(); console.log(await writeSnapshot(c, '/data', require('./apps/api/dist/database/migrations.js').MIGRATIONS.length)); c.release(); await pool.end(); })()`).trim();
  await call('POST', '/files/folders', { as: before, body: { parentId: null, name: 'made after the copy' } });

  // The copy by hand that the guide describes, and back again
  compose('down');
  const volume = (name, ...args) => execFileSync('docker', ['run', '--rm', '-v', `${project}_${name}:/v`, '-v', `${tmp}:/copy`, 'postgres:17-alpine', ...args], { encoding: 'utf8' });
  for (const name of ['dainas_database', 'dainas_files']) volume(name, 'tar', 'czf', `/copy/${name}.tar.gz`, '-C', '/v', '.');
  execFileSync('docker', ['volume', 'rm', `${project}_dainas_database`, `${project}_dainas_files`], { stdio: 'ignore' });
  compose('create', '--no-build');
  for (const name of ['dainas_database', 'dainas_files']) volume(name, 'tar', 'xzf', `/copy/${name}.tar.gz`, '-C', '/v');
  compose('up', '-d', '--no-build');
  await until('start on the copied volumes', healthy, 90);
  check((await download(before, current.id)) === sha256(content), 'both volumes copied by hand and put back: everything is there');
  volume('dainas_files', 'sh', '-c', 'rm -f /copy/*.tar.gz');

  compose('down');
  execFileSync('docker', ['volume', 'rm', `${project}_dainas_database`], { stdio: 'ignore' });
  compose('up', '-d', '--wait', 'postgres');
  const restored = compose('run', '--rm', '-T', 'api', 'node', 'apps/api/dist/database/migrate.js', 'restore', written);
  compose('up', '-d', '--no-build');
  await until('start with the restored database', healthy, 90);
  check((await call('GET', '/files', { as: before })).status === 401, 'after going back nobody stays signed in');
  const again = inside(await login('chosen by meera'));
  const names = ((await call('GET', '/files', { as: again })).json?.items ?? []).map((i) => i.name);
  check(/Restored \d+ rows/.test(restored) && names.includes('big.bin') && !names.includes('made after the copy'), 'going back restores the state of the copy');
  check((await download(again, current.id)) === sha256(content), 'and the files are the right ones');
}

try {
  await main();
} catch (err) {
  check(false, `stopped: ${err?.stderr || err?.stack || err}`);
  try {
    console.log(apiLog().split('\n').slice(-25).join('\n'));
  } catch {
    // the stack may not exist
  }
} finally {
  try {
    compose('down', '-v', '--rmi', 'local');
    const left = execFileSync('docker', ['volume', 'ls', '-q'], { encoding: 'utf8' }).split('\n').filter((v) => v.startsWith(`${project}_`));
    check(!left.length, `nothing is left behind ${left.join(' ')}`);
  } catch (err) {
    check(false, `clean-up: ${err.stderr || err}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : 'All passed');
process.exit(failed ? 1 : 0);

/**
 * Runs the real Docker Compose project, kills it at bad moments and checks that nothing is lost.
 *   node tests/stack/crash.mjs crash|rescue|backup|replace|full|out|uploads|upgrade|large [--no-build]
 * crash:  killed while files arrive and while they are saved, database gone, everything started again.
 * rescue: every instruction of docs/INSTALL.md for bad days.
 * backup: backup while files are saved, machine lost, everything back onto an empty one.
 * replace: the database or the worker killed while a restored copy replaces the server.
 * full:   the backup disk fills up, at any point of a backup.
 * out:    all files out of the volumes, without the server.
 * uploads: the client of the web app sends 2 GB and is interrupted at every single part. Needs the packages built, and 6 GB of space.
 * upgrade: version 0.3.0 with files in it, updated to this one, back again, and updated once more. UPGRADE_FROM=0.2.0 begins with that one.
 *          Needs the commit of that version in git.
 * large:  LARGE_GB (default 50, at least 12) in total on the disk, half files and half backup, then the machine is lost. Takes long.
 * The parts can run at the same time, except large.
 * Uses its own project name, volumes and port, and removes all of them at the end.
 * STACK_SUBNET: a free subnet, needed only where Docker has no address pool left, e.g. 10.213.78.0/28
 */
import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const part = process.argv[2];
const PORTS = { crash: '14210', rescue: '14211', backup: '14212', replace: '14213', full: '14214', large: '14215', out: '14216', uploads: '14217', upgrade: '14218' };
/** The last commits of the versions that can be updated to this one. */
const BEFORE = { '0.2.0': '63782a87c545b105e781ce609a0f011aaaadee13', '0.3.0': '66e7307ef2fb3d27e5f471a8a36d118919c828a5' }[process.env.UPGRADE_FROM ?? '0.3.0'];
if (!BEFORE) throw new Error('UPGRADE_FROM: 0.2.0 or 0.3.0');
if (!PORTS[part]) throw new Error('Usage: node tests/stack/crash.mjs crash|rescue|backup|replace|full|out|uploads|upgrade|large [--no-build]');
const project = `dainas-stack-test-${part}`;
const port = process.env.STACK_PORT ?? PORTS[part];
const base = `http://localhost:${port}/api/v1`;
const SMALL_DISK = 120_000_000;
const CHUNK = 32 * 1024 * 1024;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-stack-'));
const run = promisify(execFile);
/** Where the version lies that runs at the moment. */
let source = root;

fs.writeFileSync(
  path.join(tmp, 'env'),
  `POSTGRES_PASSWORD='${`${crypto.randomBytes(24).toString('base64')}/#%41`}'\nWEB_ORIGIN=http://localhost:${port}\nWEB_PORT=${port}\nBACKUP_DISK=${tmp}/disk\n`,
  { mode: 0o600 }
);
fs.mkdirSync(path.join(tmp, 'disk'));
// The server runs as user 1000. For anybody else, start this as root.
if (process.getuid() === 0) {
  fs.chmodSync(tmp, 0o755);
  fs.chownSync(path.join(tmp, 'disk'), 1000, 1000);
} else if (process.getuid() !== 1000 && ['backup', 'replace', 'large'].includes(part)) throw new Error('Start this as the user 1000 or as root.');
const subnet = process.env.STACK_SUBNET;
fs.writeFileSync(
  path.join(tmp, 'net.yml'),
  [
    subnet ? `networks:\n  dainas:\n    ipam:\n      config:\n        - subnet: ${subnet}\n` : 'services: {}\n',
    // A small disk of its own. It lives as long as the worker, so the worker is never restarted here.
    part === 'full' ? `${subnet ? 'services:' : ''}\n  worker:\n    volumes: ["small_disk:/backup"]\nvolumes:\n  small_disk:\n    driver_opts: { type: tmpfs, device: tmpfs, o: "size=${SMALL_DISK},uid=1000" }\n` : ''
  ].join('').replace('services: {}\n\n', 'services:\n')
);
const composeArgs = (...args) => [
  'compose', '-p', project, '--env-file', `${tmp}/env`, '-f', 'docker-compose.yml', '-f', `${tmp}/net.yml`,
  ...(['backup', 'replace', 'large'].includes(part) ? ['-f', 'infrastructure/docker/backup.yml'] : []), ...args
];
const compose = (...args) =>
  execFileSync('docker', composeArgs(...args), { cwd: source, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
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
  // What an interrupted run may have left. A single command of it can still be running.
  const old = execFileSync('docker', ['ps', '-aq', '--filter', `label=com.docker.compose.project=${project}`], { encoding: 'utf8' }).split('\n').filter(Boolean);
  if (old.length) execFileSync('docker', ['rm', '-f', ...old], { stdio: 'ignore' });
  if (part === 'upgrade') {
    source = path.join(tmp, 'before');
    fs.mkdirSync(source);
    execFileSync('tar', ['x', '-C', source], { input: execFileSync('git', ['archive', BEFORE], { cwd: root, maxBuffer: 512e6 }) });
  }
  compose('down', '-v');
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

  await { crash: () => crashes(pc, laptop), rescue: () => rescues(owner, pc), backup: () => backups(owner, pc), replace: () => replacements(owner, pc), full: () => fullDisk(owner, pc), large: () => large(owner, pc), out: () => filesOut(owner, pc), uploads: () => uploads(pc), upgrade: () => upgrades(owner, pc) }[part]();

  const page = await fetch(`http://localhost:${port}/`);
  check(Boolean(page.headers.get('content-security-policy')), 'pages carry the content security policy');
  // Programs for calendars begin here, and must not be sent to http or to a port inside
  const known = await fetch(`http://localhost:${port}/.well-known/caldav`, { redirect: 'manual' });
  check(known.status === 308 && known.headers.get('location') === '/dav/', 'programs for calendars find their address');
  check((await call('GET', '/docs')).status === 404, 'the API documentation is off');
  // The address of a public link is its key
  for (const url of [`http://localhost:${port}/s/link-${project}`, `${base}/public/link-${project}`, `http://localhost:${port}/seen-${project}`]) await fetch(url);
  await sleep(500);
  const log = compose('logs', '--no-color', 'web', 'api');
  check(log.includes(`/seen-${project}`) && !log.includes(`link-${project}`), 'addresses of public links are not in the log');
}

async function crashes(pc, laptop) {
  // The library for pictures in the real container, which is read-only and has no rights
  const dot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const { id: dotId } = await begin(pc, 'dot.png', dot);
  await send(pc, dotId, dot);
  const preview = await call('GET', `/files/${(await complete(pc, dotId, dot)).json.id}/preview`, { as: pc });
  check(preview.status === 200 && preview.headers.get('content-type') === 'image/webp', `a small picture is made (${preview.status})`);

  // The same for the reader of words, which runs in the worker
  const note = Buffer.from('elephant in the container');
  const { id: noteId } = await begin(pc, 'note.txt', note);
  await send(pc, noteId, note);
  await complete(pc, noteId, note);
  const asked = Date.now();
  if (await until('words inside a file are found', async () => (await call('GET', '/search?q=elephant', { as: pc })).json.items[0]?.name === 'note.txt', 30)) {
    check(true, `words inside a file are found after ${((Date.now() - asked) / 1000).toFixed(1)} s`);
  }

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
  await fetch(`${base}/public/link-${project}`); // An error of the web server, which must not name the link either
  compose('up', '-d', '--no-build');
  await until('return after a crash', healthy);
  const kept = (await call('GET', `/uploads/${upload.id}`, { as: pc })).json.received;
  check(kept >= CHUNK && kept < big.length, `the finished part of the upload was kept (${Math.round(kept / 1e6)} MB)`);
  await send(pc, upload.id, big);
  const first = await complete(pc, upload.id, big);
  check(first.status === 200 && first.json.sha256 === sha256(big), 'the upload continues and ends with the right checksum');

  // Several files as one download, through the web server as people use it
  const folder = (await call('POST', '/files/folders', { as: pc, body: { parentId: null, name: 'packed' } })).json;
  const copied = (await call('POST', '/files/batch', { as: pc, body: { action: 'copy', ids: [first.json.id], parentId: folder.id } })).json.items[0];
  const { token, bytes } = (await call('POST', '/files/archive', { as: pc, body: { ids: [folder.id] } })).json;
  const zip = await fetch(`${base}/files/archive/${token}`, { headers: pc, signal: AbortSignal.timeout(60_000) });
  const packed = Buffer.from(await zip.arrayBuffer());
  const start = packed.indexOf('packed/big.bin') + 'packed/big.bin'.length + 9; // The exact time takes 9 bytes
  check(!copied.error && bytes === big.length && Number(zip.headers.get('content-length')) === packed.length && packed.subarray(start, start + big.length).equals(big), 'a folder arrives whole as one ZIP file, with its length announced');
  await call('DELETE', `/files/${folder.id}`, { as: pc });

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
    // One measurement can mislead: go on until the crashes came from both sides
    if (outcomes.length === delays.length && delays.length < 14) {
      if (!outcomes.some((o) => o.includes('new'))) delays.push(Math.round(Math.max(...delays) * 1.5 + 100));
      else if (!outcomes.some((o) => o.includes('old'))) delays.push(0);
    }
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
  for (let cursor = '', more = true; more; ) {
    const page = (await call('GET', `/sync/changes?cursor=${encodeURIComponent(cursor)}`, { as: laptop })).json;
    page.changes.forEach((c) => seen.set(c.id, c.item));
    [cursor, more] = [page.cursor, page.hasMore];
  }
  // As a client does: what is deleted takes everything inside with it
  const isGone = (c) => c === null || (c.parentId !== null && isGone(seen.get(c.parentId) ?? null));
  const there = [...seen.values()].filter((c) => !isGone(c)).map((c) => `${c.id} ${c.sha256}`).sort();
  check(seen.get(current.id)?.sha256 === sha256(content) && there.join() === items.map((i) => `${i.id} ${i.sha256}`).sort().join(), 'a second device learns the same state');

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
    await until('the worker finishes', async () => ['done', 'failed'].includes((job = (await call('GET', `/admin/backups/jobs/${id}`, { as: me })).json).state), 60);
    return job;
  };
  const save = async (name) => {
    const data = crypto.randomBytes(300_000);
    const u = await begin(pc, name, data);
    await send(pc, u.id, data);
    return (await complete(pc, u.id, data)).json;
  };
  const state = async () => {
    const { status, json } = await call('GET', '/files', { as: me });
    if (status !== 200) throw new Error(`The list of files: ${status} ${JSON.stringify(json)}`);
    return json.items.map((i) => `${i.id} ${i.sha256}`).sort().join();
  };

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
  sql(`INSERT INTO audit_events (action, target) SELECT 'test.filled', repeat('x', 100) FROM generate_series(1, 300000)`);
  const outcomes = [];
  let now = later;
  let side = 'copy';
  for (const [i, wait] of [0, 250, 500, 800, 1100, 1500, 2000, 4500].entries()) {
    const { madeAt } = (await call('GET', `/admin/restores/${side}`, { as: me })).json;
    const asked = await call('POST', `/admin/restores/${side}/promote`, { as: me, body: { confirm: `localhost:${port}`, madeAt } });
    if (asked.status !== 202) return check(false, `asked for the replacement: ${asked.status} ${JSON.stringify(asked.json)}`);
    // Counted from the moment when the worker takes the job
    const running = `SELECT state FROM jobs WHERE id = '${asked.json.id}'`;
    // A worker that was killed can leave its lock behind, until the database notices that nobody is there
    let waiting = true;
    for (const end = Date.now() + 60_000; waiting && Date.now() < end; ) waiting = sql(running) === 'queued';
    if (waiting) return check(false, `after ${wait} ms: no worker took the job within a minute`);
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

const backupTool = (...args) => compose('exec', '-T', 'worker', 'node', 'apps/api/dist/backup.js', ...args);
/** Disk and key. Gives back the recovery key. */
function prepareBackup() {
  backupTool('use-disk', '--same-disk');
  const key = /^ {2}(([A-Z0-9]{4}-){5}[A-Z0-9]{4})$/m.exec(backupTool('new-key'))[1];
  backupTool('confirm-key', key.slice(-4));
  return key;
}
async function jobDone(owner, id, seconds) {
  let job;
  await until('the worker finishes', async () => !['queued', 'running'].includes((job = (await call('GET', `/admin/backups/jobs/${id}`, { as: owner })).json).state), seconds);
  return job;
}

/** The backup disk fills up: at every point the backup before stays whole, and the next one works again. */
async function fullDisk(owner, pc) {
  const inWorker = (script) => compose('exec', '-T', 'worker', 'sh', '-c', script).trim();
  const backUp = async () => jobDone(owner, (await call('POST', '/admin/backups', { as: owner })).json.id, 60);
  const overview = async () => (await call('GET', '/admin/backups', { as: owner })).json;
  const save = async (name, size) => {
    const data = crypto.randomBytes(size);
    const u = await begin(pc, name, data);
    await send(pc, u.id, data);
    return (await complete(pc, u.id, data)).json;
  };
  prepareBackup();
  for (let i = 0; i < 5; i += 1) await save(`first-${i}.bin`, 10_000_000);
  check((await backUp()).state === 'done', 'a backup while there is room');
  const [good] = (await overview()).backups;
  const used = () => Number(inWorker('du -sk /backup | cut -f1'));

  // Far too much
  const large = [];
  for (let i = 0; i < 10; i += 1) large.push(await save(`too-much-${i}.bin`, 10_000_000));
  const refused = await backUp();
  check(refused.state === 'failed' && /disk is full/.test(refused.error), `the backup says why: ${refused.error}`);
  const now = await overview();
  check(now.lastGood === good.createdAt && now.backups.length === 1 && /full/.test(now.lastError), 'the backup before is still there, and the trouble is shown');
  check(/is complete/.test(backupTool('check')), 'and every file of it is whole');
  check((await call('GET', '/files', { as: pc })).status === 200 && Boolean((await save('meanwhile.txt', 1000)).id), 'people go on working');
  for (const f of large) {
    await call('DELETE', `/files/${f.id}`, { as: pc });
    await call('DELETE', `/trash/${f.id}`, { as: pc });
  }
  check((await backUp()).state === 'done' && (await overview()).lastError === null, 'with less to copy, the next backup works by itself');

  // Hardly any room: it ends while the list, a file or the report is written
  const outcomes = [];
  await save('small.bin', 100_000);
  for (const room of [0, 4, 8, 12, 16, 60, 100, 104, 108, 112, 116, 120, 128, 160, 200]) {
    inWorker(`rm -f /backup/filler; free=$(df -k /backup | tail -1 | awk '{print $4}'); dd if=/dev/zero of=/backup/filler bs=1024 count=$((free - ${room})) 2>/dev/null`);
    const before = (await overview()).lastGood;
    const { state, error } = await backUp();
    if (state === 'failed' && !/disk is full/.test(error)) check(false, `with ${room} KB the reason is wrong: ${error}`);
    if (!/is complete/.test(backupTool('check'))) check(false, `with ${room} KB the newest backup is not whole`);
    if (state === 'failed' && (await overview()).lastGood !== before) check(false, `with ${room} KB a good backup was lost`);
    outcomes.push(`${room} KB ${state}`);
    if (state === 'done') await save(`small-${room}.bin`, 100_000); // Something new for the next one
  }
  console.log(`     ${outcomes.join(', ')}`);
  check(outcomes.some((o) => o.endsWith('failed')) && outcomes.some((o) => o.endsWith('done')), `${outcomes.length} nearly full disks: the newest backup is always whole`);
  inWorker('rm -f /backup/filler');
  check((await backUp()).state === 'done', 'with room again, the next backup works');
  const left = inWorker(`find /backup -name '*.part' -o -name '*.unfinished' | wc -l`);
  check(left === '0', `no halves are left (${used()} KB used)`);
}

/** Runs inside the API container: many files straight into the storage, as uploads would leave them. */
const FILL = `
const { Pool } = require('pg'); const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
(async () => {
  const [small, smallBytes, middle, middleBytes] = process.argv.slice(1).map(Number);
  const pool = new Pool({ max: 4 });
  const { rows: [{ id: space, person_id: person }] } = await pool.query('SELECT id, person_id FROM spaces WHERE person_id IS NOT NULL LIMIT 1');
  const { rows: [{ revision }] } = await pool.query('UPDATE spaces SET revision = revision + 1 WHERE id = $1 RETURNING revision', [space]);
  const folders = [];
  for (let i = 0; i < Math.ceil((small + middle) / 1000); i += 1) folders.push((await pool.query("INSERT INTO nodes (space_id, name, name_key, kind, revision) VALUES ($1, $2, $2, 'folder', $3) RETURNING id", [space, 'folder ' + i, revision])).rows[0].id);
  const pieces = crypto.randomBytes(64 * 1024 * 1024);
  let next = 0;
  await Promise.all([0, 1, 2, 3].map(async () => {
    while (next < small + middle) {
      const from = next; const to = Math.min(from + (from < small ? 500 : 20), small + middle); next = to;
      const batch = [];
      for (let i = from; i < to; i += 1) {
        // From 1 KB to twice the average, and none equal to another
        const size = i < small ? 1024 + Math.floor(Math.random() * 2 * smallBytes) : middleBytes;
        const start = Math.floor(Math.random() * (pieces.length - size));
        const data = Buffer.concat([crypto.randomBytes(16), pieces.subarray(start, start + size)]);
        const hash = crypto.createHash('sha256').update(data).digest('hex');
        const dir = path.join('/data/blobs', hash.slice(0, 2), hash.slice(2, 4));
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        await fs.promises.writeFile(path.join(dir, hash), data, { mode: 0o600 });
        batch.push({ hash, size: data.length, node: crypto.randomUUID(), version: crypto.randomUUID(), name: 'file ' + i + '.bin', folder: folders[Math.floor(i / 1000)] });
      }
      const col = (k) => batch.map((b) => b[k]);
      const c = await pool.connect();
      await c.query('BEGIN');
      await c.query('INSERT INTO blobs (hash, size) SELECT * FROM unnest($1::text[], $2::bigint[])', [col('hash'), col('size')]);
      await c.query("INSERT INTO nodes (id, space_id, parent_id, name, name_key, kind, version_id, revision) SELECT n, $5, f, t, t, 'file', v, $6 FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::uuid[]) AS x(n, f, t, v)", [col('node'), col('folder'), col('name'), col('version'), space, revision]);
      await c.query("INSERT INTO versions (id, node_id, blob_hash, size, mime_type, created_by) SELECT v, n, h, s, 'application/octet-stream', $5 FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::bigint[]) AS x(v, n, h, s)", [col('version'), col('node'), col('hash'), col('size'), person]);
      await c.query('COMMIT');
      c.release();
    }
  }));
  await pool.query('UPDATE spaces SET used_bytes = (SELECT SUM(size) FROM blobs) WHERE id = $1', [space]);
  await pool.end();
})().catch((err) => { console.error(err); process.exit(1); });`;

async function large(owner, pc) {
  const total = Number(process.env.LARGE_GB ?? 50) * 1e9;
  const free = () => { const s = fs.statfsSync(tmp); return s.bavail * s.bsize; };
  // The files and their backup, never more than the total, and a reserve for whatever else runs here
  if (free() < total + 30e9) return check(false, `${Math.round((total + 30e9) / 1e9)} GB of free space are needed`);
  const [film, small, middle] = [0.32, 0.24, 0.42].map((part) => (total / 2) * part);
  const smallCount = Math.round(small / 60_000);
  const middleCount = Math.round(middle / 20_000_000);
  let lowest = free();
  const seconds = (from) => Math.round((Date.now() - from) / 1000);
  const speed = (bytes, s) => `${s} s, ${Math.round(bytes / 1e6 / Math.max(1, s))} MB/s`;
  const memory = {};
  let slow = 0;
  let asked = 0;
  let refused = 0;
  /** Meanwhile somebody opens a folder every quarter of a second, and the memory is watched. */
  const watching = async (what, work) => {
    let busy = true;
    [slow, asked, refused] = [0, 0, 0];
    const person = (async () => {
      while (busy) {
        const from = performance.now();
        const { status } = await call('GET', '/files', { as: pc }).catch(() => ({ status: 0 }));
        asked += 1;
        if (status !== 200) refused += 1;
        slow = Math.max(slow, performance.now() - from);
        lowest = Math.min(lowest, free());
        await sleep(250);
      }
    })();
    const meter = (async () => {
      while (busy) {
        for (const s of ['api', 'worker', 'postgres']) {
          const { stdout } = await run('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', `${project}-${s}-1`]).catch(() => ({ stdout: '' }));
          const [, n, unit] = /^([\d.]+)(\w+)/.exec(stdout) ?? [];
          if (n) memory[s] = Math.max(memory[s] ?? 0, Math.round(Number(n) * ({ GiB: 1024, MiB: 1, KiB: 1 / 1024 }[unit] ?? 0)));
        }
        await sleep(2000);
      }
    })();
    const from = Date.now();
    const result = await work().finally(() => (busy = false));
    const took = seconds(from);
    await Promise.all([person, meter]);
    check(!refused, `${what}: a folder was opened ${asked} times meanwhile, at most ${(slow / 1000).toFixed(1)} s`);
    return { result, took };
  };
  const signIn = async (password) => {
    const res = await call('POST', '/auth/login', { body: { username: 'meera', password } });
    return res.status === 200 && res.json.csrfToken ? { Cookie: /dainas_sid=[^;]+/.exec(res.headers.get('set-cookie') ?? '')[0], 'X-CSRF-Token': res.json.csrfToken } : null;
  };
  /** Important actions need a sign-in of the last ten minutes, and the steps here take longer. */
  const important = async (method, url, body) => {
    Object.assign(owner, await signIn('correct horse battery'));
    const res = await call(method, url, { as: owner, body });
    if (res.status >= 300) throw new Error(`${method} ${url}: ${res.status} ${JSON.stringify(res.json)}`);
    return res;
  };
  const status = async () => (await call('GET', '/admin/status', { as: owner })).json;
  const backUp = async () => jobDone(owner, (await important('POST', '/admin/backups')).json.id, 7200);
  const overview = async () => (await call('GET', '/admin/backups', { as: owner })).json;
  const rest = () => until('the worker comes to rest', async () => { const o = await overview(); return o.running === null && o.restoreTest !== null; }, 7200);

  const recovery = prepareBackup();
  let from = Date.now();
  await run('docker', composeArgs('exec', '-T', 'api', 'node', '-e', FILL, String(smallCount), '58000', String(middleCount), '20000000'), { cwd: root, maxBuffer: 1e8 });
  compose('exec', '-T', 'api', 'sync');
  const filled = await status();
  console.log(`     ${smallCount} small and ${middleCount} middle files, ${(filled.storedBytes / 1e9).toFixed(1)} GB, in ${seconds(from)} s`);
  const early = await call('POST', '/uploads', { as: pc, body: { parentId: null, name: 'film.bin', size: Math.round(film) } });
  check(early.status === 507 && early.json.code === 'NEEDS_BACKUP' && filled.limitBytes !== null, 'without a working backup no more files are taken');

  const first = await watching('first backup', backUp);
  check(first.result.state === 'done' && first.result.result.copied === smallCount + middleCount, `the first backup: ${speed(filled.storedBytes, first.took)}`);
  await important('PUT', '/admin/backups/settings', { enabled: true, hour: (new Date().getUTCHours() + 12) % 24, timeZone: 'UTC' });
  await sleep(4000);
  const tested = await watching('check and restore test', async () => { await rest(); return overview(); });
  check(tested.result.restoreTest?.ok === true && tested.result.problem === null, `every file read again twice and restored into a copy, by itself: ${tested.took} s ${tested.result.problem ?? ''}`);
  check((await status()).limitBytes === null, 'the limit is gone');

  // One very large file, through the web server
  from = Date.now();
  const u = (await call('POST', '/uploads', { as: pc, body: { parentId: null, name: 'film.bin', size: Math.round(film) } })).json;
  const digest = crypto.createHash('sha256');
  for (let at = 0; at < Math.round(film); ) {
    const data = crypto.randomBytes(Math.min(CHUNK, Math.round(film) - at));
    digest.update(data);
    const res = await call('PUT', `/uploads/${u.id}?offset=${at}`, { as: pc, body: data });
    if (res.status !== 200) return check(false, `a chunk was refused: ${res.status} ${JSON.stringify(res.json)}`);
    at = res.json.received;
  }
  const filmHash = digest.digest('hex');
  const sent = seconds(from);
  from = Date.now();
  const saved = await call('POST', `/uploads/${u.id}/complete`, { as: pc, body: { sha256: filmHash }, timeout: 900_000 });
  check(saved.status === 200 && saved.json.sha256 === filmHash, `one file of ${(film / 1e9).toFixed(1)} GB: sent in ${sent} s, finished in ${seconds(from)} s (${saved.status} ${saved.json.code ?? ''})`);

  const second = await watching('second backup', backUp);
  check(second.result.state === 'done' && second.result.result.copied === 1, `the second backup copies only the new file: ${second.took} s`);
  const third = await watching('backup without changes', backUp);
  check(third.result.state === 'done' && third.result.result.copied === 0, `and without any change: ${third.took} s`);

  // Going back while everything is there
  const [{ name }] = (await overview()).backups;
  const made = await watching('restored copy', async () => jobDone(owner, (await important('POST', '/admin/restores', { name })).json.id, 7200));
  check(made.result.state === 'done', `a copy beside the server: ${made.took} s ${made.result.error ?? ''}`);
  from = Date.now();
  const copy = await call('GET', '/admin/restores/copy', { as: owner, timeout: 120_000 });
  check(copy.status === 200, `what would change is shown after ${((Date.now() - from) / 1000).toFixed(1)} s`);
  from = Date.now();
  const swap = await important('POST', '/admin/restores/copy/promote', { confirm: copy.json.serverName, madeAt: copy.json.madeAt });
  let me = null;
  if (swap.status === 202) await until('everybody has to sign in again', async () => (await call('GET', '/files', { as: owner })).status === 401, 300);
  const swapped = seconds(from);
  await until('sign in after replacing', async () => Boolean((me = await signIn('correct horse battery'))), 60);
  const afterSwap = (await call('GET', '/admin/status', { as: me })).json;
  check(swap.status === 202 && afterSwap.storedBytes === filled.storedBytes + Math.round(film), `the server was replaced by the copy within ${swapped} s`);
  from = Date.now();
  const gone = await call('DELETE', '/admin/restores/replaced', { as: me, body: { madeAt: (await call('GET', '/admin/restores/replaced', { as: me, timeout: 120_000 })).json.madeAt } });
  check((await jobDone(me, gone.json.id, 3600)).state === 'done', `the state before is deleted: ${seconds(from)} s`);

  // The machine is lost. Its files go first, so the total is never exceeded.
  compose('down', '-v');
  from = Date.now();
  compose('up', '-d', '--wait', 'postgres');
  const said = await new Promise((resolve, reject) => {
    const child = execFile('docker', composeArgs('run', '--rm', '-T', '--no-deps', 'worker', 'node', 'apps/api/dist/backup.js', 'restore'), { cwd: root, maxBuffer: 1e8 }, (err, out) => (err ? reject(err) : resolve(out)));
    child.stdin.end(`${recovery}\n`);
  });
  lowest = Math.min(lowest, free());
  compose('up', '-d', '--no-build');
  await until('start of the restored server', healthy, 180);
  const back = seconds(from);
  check(said.includes(`Restored ${smallCount + middleCount + 1} files`), `the lost machine runs again: ${speed(filled.storedBytes + film, back)}`);
  const left = audit();
  check(left === 0, 'nothing too much and nothing too little on the disk');
  check((await call('GET', '/files', { as: pc })).status === 401, 'nobody comes in before the server is opened');
  console.log(`     most memory: ${Object.entries(memory).map(([k, v]) => `${k} ${v} MB`).join(', ')}; least free space ${Math.round(lowest / 1e9)} GB`);
}

/** As docs/INSTALL.md describes it. The server is gone, only its two volumes are there. */
async function filesOut(owner, pc) {
  const put = async (name, data, more = {}) => {
    const { json: u } = await call('POST', '/uploads', { as: pc, body: { parentId: null, name, size: data.length, modifiedAt: '2024-05-06T07:08:09.000Z', ...more } });
    if (data.length) await send(pc, u.id, data);
    return (await complete(pc, u.id, data)).json;
  };
  const folder = async (name, more = {}) => (await call('POST', '/files/folders', { as: pc, body: { parentId: null, name, ...more } })).json.id;
  const random = (n) => crypto.randomBytes(n);
  const expected = new Map(); // path, checksum
  const own = 'Files/Files of Meera (meera)';
  const keep = async (dir, name, data, more) => {
    expected.set(`${dir}/${name}`, sha256(data));
    return put(name, data, more);
  };
  const strange = [`it's "quoted" $(touch oops) \`id\``, '-rf *', ' படங்கள் 2026 ', '% & ; | < > ? : #', 'trailing dot.'];
  for (const name of strange) await keep(own, name, random(500));
  await keep(own, 'empty.txt', Buffer.alloc(0));
  await keep(own, 'big.bin', random(20_000_000));
  const deep = await folder('Photos');
  const inner = await folder('Größe & mehr', { parentId: deep });
  await folder('nothing inside', { parentId: inner });
  const twice = random(1000);
  await keep(`${own}/Photos/Größe & mehr`, 'beach.jpg', twice, { parentId: inner });
  await keep(`${own}/Photos`, 'the same.jpg', twice, { parentId: deep });
  const old = random(700);
  const { versionId } = await put('plan.txt', old);
  await keep(own, 'plan.txt', random(800), { replaces: versionId });
  const thrown = random(900);
  await call('DELETE', `/files/${(await put('thrown away.txt', thrown)).id}`, { as: pc });
  const spaces = new Map(); // The ID, and the checksum of its file
  for (const name of ['Team A/B', 'Same', 'same', 'Same (2)']) {
    const spaceId = (await call('POST', '/workspaces', { as: owner, body: { name, kind: 'business' } })).json.id;
    const data = random(300);
    await put('w.bin', data, { spaceId });
    const label = `Files/Workspace ${name.replace('/', '_')}${/^same$/i.test(name) ? ` ${spaceId.slice(0, 8)}` : ''}`;
    spaces.set(spaceId, name);
    expected.set(`${label}/w.bin`, sha256(data));
  }
  // Its folder has been deleted for good, only the database does not know it. The API never does this.
  const gone = await folder('gone');
  const orphan = random(350);
  await put('orphan.txt', orphan, { parentId: gone });
  let parentId = null;
  for (let i = 0; i < 20; i += 1) parentId = await folder(`${i} ${'x'.repeat(240)}`, { parentId });
  const far = random(400);
  await put('far away.txt', far, { parentId });

  const sums = (dir) => {
    const found = new Map();
    for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) if (e.isFile()) {
      const file = path.join(e.parentPath, e.name);
      found.set(path.relative(dir, file), sha256(fs.readFileSync(file)));
    }
    return found;
  };
  const right = (found) => [...expected].filter(([p, sum]) => found.get(p) !== sum).map(([p]) => p);
  const script = path.join(root, 'scripts/get-files-out.sh');
  const names = ['--files', `${project}_dainas_files`, '--database', `${project}_dainas_database`];
  const get = (...args) => run('sh', [script, ...names, ...args], { maxBuffer: 64e6 }).then((r) => ({ code: 0, text: r.stdout + r.stderr }), (err) => ({ code: err.code, text: err.stdout + err.stderr }));
  const out = path.join(tmp, 'out');

  check(/still runs/.test((await get(out)).text) && !fs.existsSync(out), 'nothing is taken from a server that runs');
  compose('exec', '-T', 'postgres', 'psql', '-U', 'dainas', '-d', 'dainas', '-qc', `UPDATE nodes SET purged_at = NOW() WHERE id = '${gone}'`);
  await kill('postgres'); // Not even stopped in order
  compose('down');
  const print = () => ['dainas_files', 'dainas_database'].map((v) => execFileSync('docker', ['run', '--rm', '--network', 'none', '-v', `${project}_${v}:/v:ro`, 'postgres:17-alpine', 'sh', '-c', 'cd /v && find . -type f -exec sha256sum {} + | sort | sha256sum; find . -exec stat -c "%n %Y %Z %s %a %u" {} + | sort | sha256sum'], { encoding: 'utf8' })).join();
  const before = print();

  const full = path.join(tmp, 'full');
  fs.mkdirSync(full);
  fs.writeFileSync(path.join(full, 'mine.txt'), 'x');
  check(/not empty/.test((await get(full)).text) && fs.readdirSync(full).length === 1, 'a folder with other things is refused');
  check(/no Docker volume/.test((await run('sh', [script, '--files', 'no-such-volume', out]).catch((err) => ({ text: err.stderr }))).text), 'a wrong name is refused, and makes no empty volume');

  const first = await get(out);
  let found = sums(out);
  check(first.code === 0 && !right(found).length, `every file is out, under its name, with the right content ${right(found).join(', ')}${first.code ? first.text : ''}`);
  const list = found.has('Under another name.txt') ? fs.readFileSync(path.join(out, 'Under another name.txt'), 'utf8') : '';
  check([...found].some(([p, sum]) => p.startsWith('Under another name/') && sum === sha256(far)) && list.includes('far away.txt'), 'a path that is too long gets another name, and the list says which');
  check([...found].some(([p, sum]) => p.startsWith('Lost/') && p.endsWith('/orphan.txt') && sum === sha256(orphan)), 'a file without its folder lies in "Lost"');
  check(first.text.includes('1 files in the trash'), 'what was left out is said');
  check(fs.existsSync(path.join(out, `${own}/Photos/Größe & mehr/nothing inside`)), 'empty folders are there');
  check(fs.statSync(path.join(out, `${own}/big.bin`)).mtime.toISOString() === '2024-05-06T07:08:09.000Z', 'the files keep their dates');
  check(![...found.keys()].some((p) => /^(Trash|Older versions)\//.test(p)) && !found.has('PROBLEMS.txt'), 'trash and older versions only on request');
  check(fs.statSync(path.join(out, own, 'big.bin')).uid === process.getuid(), 'the files belong to whoever asked for them');
  check(print() === before, 'the volumes are exactly as before');

  // Cut off in the middle, and started again with more
  fs.truncateSync(path.join(out, `${own}/big.bin`), 5000);
  fs.writeFileSync(path.join(out, `${own}/empty.txt`), 'x');
  fs.rmSync(path.join(out, `${own}/plan.txt`));
  fs.writeFileSync(path.join(out, `${own}/-rf *`), Buffer.alloc(500));
  const second = await get('--trash', '--versions', out);
  found = sums(out);
  check(second.code === 0 && !right(found).length, `goes on after an interruption, and repairs what was cut off ${right(found).join(', ')}`);
  const has = (start, sum) => [...found].some(([p, s]) => p.startsWith(start) && s === sum);
  check(has('Trash/Files of Meera (meera)/', sha256(thrown)) && has(`Older versions/${own}/plan.txt/`, sha256(old)), 'the trash and older versions');

  // A disk for which "a" and "A" are the same name: here two names lead to one file
  const twin = path.join(tmp, 'twin');
  await get(twin);
  const pair = ['Files/Workspace Team A_B', 'Files/Workspace Same (2)'];
  fs.rmSync(path.join(twin, pair[1]), { recursive: true });
  fs.symlinkSync('Workspace Team A_B', path.join(twin, pair[1]));
  const merged = await get(twin);
  const apart = [...sums(twin)];
  const lost = pair.map((p) => expected.get(`${p}/w.bin`)).filter((sum) => !apart.some(([, s]) => s === sum));
  check(merged.code === 0 && !lost.length && apart.filter(([p]) => p.startsWith('Under another name/')).length === 2, 'two names that are one for the disk lose nothing');

  // The disk was not good to the server
  const blob = (p) => `/v/blobs/${expected.get(p).slice(0, 2)}/${expected.get(p).slice(2, 4)}/${expected.get(p)}`;
  execFileSync('docker', ['run', '--rm', '-v', `${project}_dainas_files:/v`, 'postgres:17-alpine', 'sh', '-c', `rm ${blob(`${own}/-rf *`)}; printf ruined | dd of=${blob(`${own}/plan.txt`)} conv=notrunc 2>/dev/null`]);
  const bad = path.join(tmp, 'bad');
  const third = await get(bad);
  const problems = fs.readFileSync(path.join(bad, 'PROBLEMS.txt'), 'utf8').trim().split('\n').sort();
  check(third.code === 1 && problems.join() === [`DAMAGED: ${own}/plan.txt`, `MISSING on the server: ${own}/-rf *`].join(), `missing and damaged files are named, and only these (${problems.join('; ')})`);
  expected.delete(`${own}/plan.txt`);
  expected.delete(`${own}/-rf *`);
  check(!right(sums(bad)).length, 'all others are out');
  const small = path.join(tmp, 'small-work');
  fs.mkdirSync(small);
  check((await get('--work', small, out)).code === 1 && fs.readdirSync(small).length === 0 && fs.statSync(small).uid === process.getuid(), 'the copy of the database can lie elsewhere, and is taken away again');
  compose('up', '-d', '--no-build');
  await until('start after it', healthy, 90);
}

/**
 * With the client that the web app uses. Its requests go through here, where they are cut off.
 * `cut` does the damage to every single one that carries content, and says how much it had sent.
 */
async function interrupted(pc, name, size, cut, half) {
  const { DainasCloudClient, UploadMemory, PAUSED } = createRequire(import.meta.url)(path.join(root, 'packages/cloud-sdk/dist/index.js'));
  const file = path.join(tmp, name);
  const digest = crypto.createHash('sha256');
  const out = fs.createWriteStream(file);
  for (let at = 0; at < size; at += CHUNK) {
    const data = crypto.randomBytes(Math.min(CHUNK, size - at));
    digest.update(data);
    if (!out.write(data)) await once(out, 'drain');
  }
  out.end();
  await once(out, 'finish');
  const seen = { cuts: 0, parts: new Set(), sent: 0, lost: 0, confirmed: 0, again: 0 };
  const real = globalThis.fetch;
  const stop = new AbortController();
  globalThis.fetch = async (url, init = {}) => {
    const options = { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), ...pc } };
    if (init.method !== 'PUT') return real(url, options);
    const offset = Number(new URL(url).searchParams.get('offset'));
    const body = Buffer.from(await init.body.arrayBuffer());
    if (offset < seen.confirmed) seen.again += 1;
    if (half && offset >= size / 2 && !stop.signal.aborted) {
      stop.abort(PAUSED); // The page is closed
      throw stop.signal.reason;
    }
    const lost = await cut(url, options.headers, body, seen.cuts, real);
    if (lost instanceof Response) return lost; // Still busy with the part before: the client deals with it
    seen.cuts += 1;
    seen.parts.add(Math.floor((offset + lost - 1) / PART));
    seen.sent += lost;
    if (lost < body.length) seen.lost += lost;
    else seen.confirmed = offset + lost; // Only the answer was lost
    throw new TypeError('The connection was cut');
  };
  try {
    const client = new DainasCloudClient(base);
    const source = () => Object.assign(blob, { name, lastModified: Date.now() });
    const blob = await fs.openAsBlob(file);
    const memory = new UploadMemory();
    let saved = await client.upload(source(), { parentId: null, memory, signal: stop.signal }).catch((err) => {
      if (!stop.signal.aborted) throw err;
      return null;
    });
    // Later, on a new page, which knows nothing but the upload
    if (!saved) saved = await client.upload(source(), { parentId: null, memory: new UploadMemory(memory.id, true) });
    return { ...seen, saved, sha: digest.digest('hex') };
  } finally {
    globalThis.fetch = real;
    fs.rmSync(file);
  }
}
const PART = 8 * 1024 * 1024; // As the client sends them

async function uploads(pc) {
  const { bavail, bsize } = fs.statfsSync(tmp);
  if (bavail * bsize < 6e9) return check(false, '6 GB of free space are needed');
  const cutAfter = (url, headers, body, bytes) =>
    new Promise((resolve) => {
      const req = http.request(url, { method: 'PUT', headers: { ...headers, 'content-type': 'application/octet-stream', 'content-length': body.length } });
      req.on('error', () => undefined);
      req.write(body.subarray(0, bytes), () => {
        req.destroy();
        resolve(bytes);
      });
    });
  const stored = async (id) => {
    const res = await fetch(`${base}/files/${id}/content`, { headers: pc });
    const digest = crypto.createHash('sha256');
    for await (const data of res.body) digest.update(data);
    return digest.digest('hex');
  };
  const right = async (what, r, size) => {
    check(r.parts.size === Math.ceil(size / PART), `${what}: ${r.cuts} requests, all interrupted, in each of ${r.parts.size} parts of ${Math.ceil(size / PART)}`);
    check(r.saved?.sha256 === r.sha && (await stored(r.saved.id)) === r.sha, `${what}: the final checksum matches, also of the download`);
    // What was cut off is sent once more, nothing else
    check(r.again === 0 && r.sent <= size + r.lost, `${what}: no finished part was sent again (${Math.round(r.sent / 1e6)} MB for ${Math.round(size / 1e6)} MB)`);
  };

  // The client waits a second after each cut. Hundreds of times would only make this test slow.
  const wait = globalThis.setTimeout;
  globalThis.setTimeout = (work, ms, ...rest) => wait(work, ms === 1000 ? 150 : ms, ...rest);
  const size = 2 * 1024 ** 3;
  const from = Date.now();
  const long = await interrupted(pc, 'film.bin', size, async (url, headers, body, turn, whole) => {
    // At the beginning, in the middle, shortly before the end; and all arrived, but the answer was lost
    if (turn % 4 < 3) return cutAfter(url, headers, body, Math.floor(body.length * [0.02, 0.5, 0.98][turn % 4]));
    const res = await whole(url, { method: 'PUT', headers, body });
    if (res.status === 409) return res;
    if (!res.ok) throw new Error(`A part was refused: ${res.status}`);
    await res.arrayBuffer();
    return body.length;
  }, true).finally(() => (globalThis.setTimeout = wait));
  console.log(`     2 GB in ${Math.round((Date.now() - from) / 1000)} s`);
  await right('2 GB, and the page closed in the middle', long, size);

  // The server dies at every part
  let back = Promise.resolve();
  const small = 9.5 * PART;
  const killed = await interrupted(pc, 'killed.bin', small, async (url, headers, body, turn) => {
    await back;
    const lost = Math.floor(body.length * (turn % 2 ? 1 : 0.9));
    const req = http.request(url, { method: 'PUT', headers: { ...headers, 'content-type': 'application/octet-stream', 'content-length': body.length } });
    req.on('error', () => undefined);
    req.write(body.subarray(0, lost));
    await sleep(150);
    await kill('api');
    req.destroy();
    back = (async () => {
      await run('docker', composeArgs('up', '-d', '--no-build'), { cwd: root });
      await until('return after a crash', healthy);
    })();
    await back;
    return lost;
  }, false);
  await right('server killed', killed, small);
  check(audit() === 0, 'nothing is stored that does not belong to a file');
  check(compose('exec', '-T', 'api', 'sh', '-c', 'ls /data/uploads | wc -l').trim() === '0', 'no unfinished uploads are left');
}

/** As docs/INSTALL.md describes it: "Update" and "Go back after an update". */
async function upgrades(owner, pc) {
  const old = source;
  const version = async () => (await call('GET', '/health')).json.version;
  const inside = (res) => ({ Cookie: /dainas_sid=[^;]+/.exec(res.headers.get('set-cookie') ?? '')?.[0] ?? '', 'X-CSRF-Token': res.json?.csrfToken ?? '' });
  const save = async (name, data, where = {}, replaces) => {
    const { json: u } = await call('POST', '/uploads', { as: pc, body: { parentId: null, name, size: data.length, ...where, ...(replaces ? { replaces } : {}) } });
    await send(pc, u.id, data);
    return (await complete(pc, u.id, data)).json;
  };
  const from = await version();

  const folder = (await call('POST', '/files/folders', { as: pc, body: { parentId: null, name: 'Papers' } })).json;
  const office = (await call('POST', '/workspaces', { as: owner, body: { name: 'Office' } })).json;
  const first = Buffer.from('A letter about a giraffe');
  const letter = await save('letter.txt', first, { parentId: folder.id });
  const second = Buffer.from('A letter about a giraffe and a zebra');
  await save('letter.txt', second, { parentId: folder.id }, letter.versionId);
  const film = crypto.randomBytes(40_000_000);
  const kept = [
    [letter.id, sha256(second)],
    [(await save('film.bin', film)).id, sha256(film)],
    [(await save('plan.txt', Buffer.from('The plan of the office'), { spaceId: office.id })).id, sha256(Buffer.from('The plan of the office'))]
  ];
  // Until 0.4.0 these could lie side by side. Afterwards the younger one has a number
  for (const name of ['report.txt', 'report.txt.']) kept.push([(await save(name, Buffer.from(`This is ${name}`))).id, sha256(Buffer.from(`This is ${name}`))]);
  const thrown = await save('thrown away.txt', Buffer.from('not needed'));
  await call('DELETE', `/files/${thrown.id}`, { as: pc });
  const half = await begin(pc, 'half.bin', film);
  await call('PUT', `/uploads/${half.id}?offset=0`, { as: pc, body: film.subarray(0, CHUNK) });
  const right = async (as) => {
    for (const [id, sum] of kept) if ((await download(as, id)) !== sum) return false;
    return (await call('GET', '/trash', { as })).json.items.some((i) => i.id === thrown.id);
  };
  check(Boolean(from) && (await right(pc)), `version ${from} is filled: folder, workspace, trash, two versions of a file, half an upload`);

  // Update
  source = root;
  compose('build');
  const started = Date.now();
  compose('up', '-d', '--no-build');
  if (!(await until('start of the new version', async () => (await healthy()) && (await version()) !== from, 120))) return;
  const to = await version();
  check(true, `updated from ${from} to ${to}, answering again after ${Math.round((Date.now() - started) / 1000)} s`);
  const copy = /A copy of it is in (\S+)/.exec(apiLog())?.[1];
  check(Boolean(copy), 'the log names the copy of the database');
  check((await call('GET', '/files', { as: owner })).status === 200 && (await right(pc)), 'people and devices stay signed in, every file and the trash are there');
  const versions = (await call('GET', `/files/${letter.id}/versions`, { as: pc })).json.items;
  const earlier = await fetch(`${base}/files/${letter.id}/versions/${versions.find((v) => !v.current)?.id}/content`, { headers: pc });
  check(versions.length === 2 && first.equals(Buffer.from(await earlier.arrayBuffer())), 'the earlier version of a file, saved before the update, can be opened');
  await send(pc, half.id, film);
  check((await complete(pc, half.id, film)).json.sha256 === sha256(film), 'an upload that began before the update is finished after it');
  await until('words in files from before the update are found', async () => (await call('GET', '/search?q=zebra', { as: pc })).json.items[0]?.name === 'letter.txt', 60);
  await save('after.txt', Buffer.from('written after the update'));
  const reports = async (as) => (await call('GET', '/files', { as })).json.items.map((i) => i.name).filter((n) => n.startsWith('report')).sort().join(', ');
  check((await reports(pc)) === 'report (2).txt, report.txt' || (await reports(pc)) === 'report.txt, report.txt (2)', `two names that Windows takes for one were told apart (${await reports(pc)})`);
  // The part in Rust starts with the update, and knows who was signed in before
  for (const url of ['/mail/accounts', '/boards', '/talk/rooms', '/calendars']) {
    if (await until(`${url} answers`, async () => (await call('GET', url, { as: owner })).status === 200, 60)) check(true, `${url} answers whoever was signed in before the update`);
  }
  audit();

  // Back
  compose('down');
  source = old;
  compose('build');
  execFileSync('docker', ['volume', 'rm', `${project}_dainas_database`], { stdio: 'ignore' });
  compose('up', '-d', '--wait', 'postgres');
  compose('run', '--rm', '-T', 'api', 'node', 'apps/api/dist/database/migrate.js', 'restore', copy);
  compose('up', '-d', '--no-build');
  if (!(await until('start of the old version', healthy, 90))) return;
  const signIn = async () => inside(await call('POST', '/auth/login', { body: { username: 'meera', password: 'correct horse battery' } }));
  let me = await signIn();
  const names = async () => (await call('GET', '/files', { as: me })).json.items.map((i) => i.name);
  check((await version()) === from && (await right(me)) && !(await names()).includes('after.txt'), `back on ${from}, as it was before the update`);
  check((await reports(me)) === 'report.txt, report.txt.', 'the two names are as they were');
  await call('POST', '/files/folders', { as: me, body: { parentId: null, name: 'made in between' } });

  // And once more
  compose('down');
  source = root;
  compose('build');
  compose('up', '-d', '--no-build');
  if (!(await until('second start of the new version', healthy, 120))) return;
  const next = /A copy of it is in (\S+)/.exec(apiLog())?.[1];
  check((await version()) === to && (await right(me)) && (await names()).includes('made in between'), 'the second update keeps what was done in between');
  check(Boolean(next) && next !== copy, 'and made a new copy of the database');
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

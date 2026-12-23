// Switches one protection off at a time, in a copy, and expects a test to notice.
// Usage: TEST_DATABASE_URL=… node tests/protections.mjs [name…]   Needs npm run build:packages before.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const root = path.resolve(import.meta.dirname, '..');
const auth = 'apps/api/src/modules/auth';
const [security, people, spaces, uploads, routes, backup] = ['security', 'people', 'spaces', 'uploads', 'routes', 'backup'].map((t) => `tests/server/${t}.test.ts`);

/** name, file, what is replaced, by what, which tests have to notice */
const CASES = [
  ['a code works twice', `${auth}/security.service.ts`, 'found !== undefined && found > step', 'found !== undefined', security],
  ['endless guessing of codes', `${auth}/security.service.ts`, "if (factor['locked']) return 'locked';", '', security],
  ['passkey without fingerprint or PIN', `${auth}/security.service.ts`, 'requireUserVerification: true,\n        credential', 'requireUserVerification: false,\n        credential', security],
  ['passkey of somebody else confirms', `${auth}/auth.controller.ts`, 'passkey.userId === session.userId &&', '', security],
  ['risky actions from an app', `${auth}/session.guard.ts`, "if (auth?.kind !== 'web') fail", 'if (!auth) fail', security],
  ['change after the session ended', `${auth}/sessions.service.ts`, 'if (!rowCount) fail(HttpStatus.UNAUTHORIZED', 'if (false) fail(HttpStatus.UNAUTHORIZED', security],
  ['administrator action after losing the role', `${auth}/sessions.service.ts`, "if (!rowCount) fail(HttpStatus.FORBIDDEN, 'ADMIN_ONLY'", "if (false) fail(HttpStatus.FORBIDDEN, 'ADMIN_ONLY'", security],
  ['mail address of an intruder survives the rescue', 'apps/api/src/maintenance/rescue.ts', 'disabled_at = NULL, email = NULL', 'disabled_at = NULL', security],
  ['mail password goes to another server', 'apps/api/src/modules/mail/mail.service.ts', '!(sameServer && old.password)', '!old?.password', security],
  ['mail without encryption', 'apps/api/src/modules/mail/mail.service.ts', 'requireTLS: true', 'requireTLS: false', security],
  ['reset link tells who exists', `${auth}/account.service.ts`, 'this.mail.inBackground(() => this.sendReset(account));', 'await this.sendReset(account);', security],
  ['given password opens a session', `${auth}/auth.controller.ts`, 'return this.askForOwnPassword(tx, person.id);', 'return null;', people],
  ['workspace without an owner', 'apps/api/src/modules/spaces/spaces.service.ts', 'if (rows.length) {\n      const names', 'if (false) {\n      const names', people],
  ['waiting account opens with its cookie', `${auth}/sessions.service.ts`, 'AND NOT s.parked AND s.expires_at', 'AND s.expires_at', people],
  ['sign-out misses an account being added', `${auth}/sessions.service.ts`, "    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 7))', [browserId]);\n", '', people],
  ['stranger adds to a browser', `${auth}/auth.controller.ts`, 'browser.sessions.some((s) => s.front && s.alive)', 'true', people],
  ['change after leaving a workspace', 'apps/api/src/modules/spaces/spaces.service.ts', 'return { ...(await this.enter(tx, userId, spaceId)), revision', "return { ...(await this.enter(this.db, userId, spaceId).catch(() => ({ spaceId, kind: 'business' as const, name: '', role: 'owner' as const }))), revision", spaces],
  ['forgotten uploads block the space', 'apps/api/src/modules/files/files.service.ts', "INTERVAL '1 hour'", "INTERVAL '9 days'", uploads],
  ['a route forgets the administrator check', 'apps/api/src/modules/mail/mail.controller.ts', '@UseGuards(SessionGuard, AdminGuard)', '@UseGuards(SessionGuard)', routes],
  ['a file is found without membership', 'apps/api/src/modules/spaces/spaces.service.ts', 'JOIN memberships m ON m.space_id = n.space_id AND m.user_id = $2 WHERE n.id = $1`', 'WHERE n.id = $1 AND $2::uuid IS NOT NULL`', routes],
  ['a backup file that was cut off', 'apps/api/src/modules/backup/format.ts', 'n[0] = last ? 1 : 0;', '', backup],
  ['damaged content goes into the backup', 'apps/api/src/modules/backup/repository.ts', "if (digest.digest('hex') !== hash) throw new DamagedBackupError('The file on the server is damaged.');", '', backup],
  ['backup without its disk', 'apps/api/src/modules/backup/backup.ts', 'if ((await readMarker(this.folder).catch(() => null)) !== wanted)', 'if (false)', backup],
  ['deleting during a backup', 'apps/api/src/modules/files/files.service.ts', "if (!rows[0]!['free']) return false;", '', backup],
  ['damaged files restored without a word', 'apps/api/src/modules/backup/backup.ts', 'if (damaged.length && !withoutDamaged)', 'if (false)', backup],
  ['checksums readable on the backup disk', 'apps/api/src/modules/backup/repository.ts', "const name = crypto.createHmac('sha256', this.nameKey).update(hash).digest('hex');", 'const name = hash;', backup],
  ['sign-in before a restored server is opened', 'apps/api/src/modules/auth/sessions.service.ts', "const { rowCount } = await tx.query('SELECT 1 FROM settings WHERE key = $1', [CLOSED_SETTING]);", 'const rowCount = 0;', backup]
];

const wanted = process.argv.slice(2);
const cases = CASES.filter(([name]) => !wanted.length || wanted.includes(name));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-protections-'));
const run = promisify(execFile);
let missed = 0;

async function check([name, file, from, to, test], i) {
  const dir = path.join(work, String(i));
  fs.mkdirSync(dir);
  for (const entry of ['apps', 'packages', 'tests', 'infrastructure', 'package.json', 'tsconfig.base.json', 'vitest.config.ts']) {
    fs.cpSync(path.join(root, entry), path.join(dir, entry), { recursive: true, filter: (p) => !/[\\/](node_modules|dist|\.angular)$/.test(p) });
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'));
  const target = path.join(dir, file);
  const code = fs.readFileSync(target, 'utf8');
  if (!code.includes(from)) throw new Error(`${name}: the code has changed, adapt tests/protections.mjs`);
  fs.writeFileSync(target, code.replace(from, () => to));
  const out = await run('npx', ['vitest', 'run', test], { cwd: dir, timeout: 120_000, maxBuffer: 64e6 }).then((r) => r.stdout, (err) => String(err.stdout));
  // Some tests must still pass: a file that does not even start proves nothing
  const plain = out.replace(/\u001b\[[0-9;]*m/g, '');
  const noticed = /Tests\s+\d+ failed \| \d+ passed/.test(plain);
  if (!noticed) missed += 1;
  console.log(`${noticed ? 'NOTICED' : 'MISSED '} ${name}`);
  fs.rmSync(dir, { recursive: true, force: true });
}

try {
  const queue = cases.map((c, i) => [c, i]);
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) await check(...next);
  }));
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(`${cases.length - missed} of ${cases.length} noticed`);
process.exit(missed ? 1 : 0);

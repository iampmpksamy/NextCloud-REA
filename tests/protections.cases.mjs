// Which protection is switched off, and which tests have to notice. Used by protections.mjs.
const auth = 'apps/api/src/modules/auth';
const [security, people, spaces, uploads, routes, backup, worker] = ['security', 'people', 'spaces', 'uploads', 'routes', 'backup', 'worker'].map((t) => `tests/server/${t}.test.ts`);

/** name, file, what is replaced, by what, which tests have to notice */
export const CASES = [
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
  ['backup without its disk', 'apps/api/src/modules/backup/backup.ts', 'if (!(await this.diskIsThere())) {\n      throw new BackupError(`The backup disk', 'if (false) {\n      throw new BackupError(`The backup disk', backup],
  ['deleting during a backup', 'apps/api/src/modules/files/files.service.ts', "if (!rows[0]!['free']) return false;", '', backup],
  ['damaged files restored without a word', 'apps/api/src/modules/backup/backup.ts', 'if (damaged.length && !options.withoutDamaged)', 'if (false)', backup],
  ['checksums readable on the backup disk', 'apps/api/src/modules/backup/repository.ts', "const name = crypto.createHmac('sha256', this.nameKey).update(hash).digest('hex');", 'const name = hash;', backup],
  ['sign-in before a restored server is opened', 'apps/api/src/modules/auth/sessions.service.ts', "const { rowCount } = await tx.query('SELECT 1 FROM settings WHERE key = $1', [CLOSED_SETTING]);", 'const rowCount = 0;', backup],
  ['a server removes backups of another one', 'apps/api/src/modules/backup/backup.ts', '(await listBackups(this.folder)).filter((b) => b.server === owner);', 'await listBackups(this.folder);', backup],
  ['a restored server writes into the folder of the original', 'apps/api/src/modules/backup/backup.ts', '[[TARGET_SETTING, OWNER_SETTING]]', '[[TARGET_SETTING]]', backup],
  ['a newer backup is noticed only half way', 'apps/api/src/modules/backup/backup.ts', "if (version > MIGRATIONS.length) throw new BackupError('This backup was made by a newer version. Install that version first.');", '', backup],
  ['a damaged proof locks out good backups', 'apps/api/src/modules/backup/repository.ts', 'right = await this.opens(', 'right = false && await this.opens(', backup],
  ['a backup during an update of the server', 'apps/api/src/modules/backup/backup.ts', "if (Number(version[0]!.v) !== MIGRATIONS.length) throw new InterruptedError('Interrupted because the server is being updated.');", '', backup],
  ['nobody hears that a list is damaged', 'apps/api/src/modules/backup/worker.service.ts', 'const bad = listDamaged || damaged.length > 0;', 'const bad = damaged.length > 0;', worker],
  ['a worker that does not run goes unnoticed', 'apps/api/src/modules/backup/backups.service.ts', 'const problem = workerDown', 'const problem = false', worker],
  ['a backup from the future counts as good', 'apps/api/src/modules/backup/backups.service.ts', 'isComplete(b) && isPast(new Date(b.createdAt), now)', 'isComplete(b)', worker],
  ['another browser opens a restored server', 'apps/api/src/modules/backup/restore.controller.ts', '!safeEqual(hashToken(token), wanted)', 'false', worker]
];

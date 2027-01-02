import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON
} from '@simplewebauthn/server';
import crypto from 'node:crypto';
import net from 'node:net';
import {
  AddPasskeySchema,
  PasskeySignInSchema,
  SecondFactorSchema,
  TicketOnlySchema,
  type AccountSecurity,
  type NewRecoveryCodes,
  type Passkey,
  type PasskeyRequest,
  type SecondFactorSetup
} from '@dainas/shared-types';
import { readableCode } from '../../common/crypto.util';
import { conflict, fail, notFound } from '../../common/errors';
import { ServerKey } from '../../common/server-key';
import { fromBase32, matchingStep, toBase32 } from '../../common/totp';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database, type Queryable } from '../../database/database.service';
import { MailService } from '../mail/mail.service';
import { AuditService } from '../system/audit.service';
import { type ActiveSession, SessionsService } from './sessions.service';
import { TicketsService } from './tickets.service';

const PRODUCT = '6DAiNAS Cloud';
const RECOVERY_CODES = 10;
const MAX_PASSKEYS = 20;
/** Wrong codes in an hour before codes are locked: first for an hour, then twice as long each time, up to a day. */
const MAX_FAILURES = 10;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type CodeCheck = 'ok' | 'wrong' | 'locked';
export interface UsedPasskey {
  id: string;
  userId: string;
  counter: number;
}

export function refuseCode(check: Exclude<CodeCheck, 'ok'>): never {
  if (check === 'locked') {
    fail(HttpStatus.TOO_MANY_REQUESTS, 'TOO_MANY_CODES', 'Too many wrong codes. Codes are locked for some hours. A passkey still works. A new password from an administrator ends the lock.');
  }
  fail(HttpStatus.FORBIDDEN, 'WRONG_CODE', 'This code is not right, or it was used already. Wait for the next one.');
}

/** Second factor, recovery codes and passkeys. */
@Injectable()
export class SecurityService {
  private readonly logger = new Logger('Security');
  private readonly rpID: string;
  /** Browsers offer passkeys only on HTTPS or localhost, and never for a bare IP address. */
  readonly passkeysAvailable: boolean;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Database) private readonly db: Database,
    @Inject(ServerKey) private readonly key: ServerKey,
    @Inject(TicketsService) private readonly tickets: TicketsService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {
    const url = new URL(config.webOrigin);
    this.rpID = url.hostname;
    this.passkeysAvailable =
      !net.isIP(url.hostname.replace(/^\[|\]$/g, '')) && (url.protocol === 'https:' || url.hostname === 'localhost');
  }

  /** For actions that could give somebody else lasting access: in a browser, and confirmed a short time ago. */
  async mustBeRecent(auth: ActiveSession | undefined): Promise<void> {
    if (auth?.kind !== 'web') fail(HttpStatus.FORBIDDEN, 'BROWSER_ONLY', 'Do this in the browser.');
    if (auth.recent) return;
    const { secondFactor, passkeys } = await this.overview(auth.userId);
    fail(HttpStatus.FORBIDDEN, 'CONFIRM_SIGN_IN', 'Confirm that it is you.', { secondFactor, passkey: passkeys > 0 });
  }

  async overview(userId: string): Promise<AccountSecurity> {
    const [r] = await this.db.query(
      `SELECT u.email, EXISTS (SELECT 1 FROM second_factors WHERE user_id = u.id) AS factor,
         (SELECT COUNT(*) FROM recovery_codes WHERE user_id = u.id) AS codes,
         (SELECT COUNT(*) FROM passkeys WHERE user_id = u.id) AS passkeys
       FROM users u WHERE u.id = $1`,
      [userId]
    );
    return {
      email: (r?.['email'] as string | null) ?? null,
      secondFactor: Boolean(r?.['factor']),
      recoveryCodesLeft: Number(r?.['codes'] ?? 0),
      passkeys: Number(r?.['passkeys'] ?? 0),
      passkeysAvailable: this.passkeysAvailable,
      mailReady: await this.mail.isReady()
    };
  }

  // ── Codes ──

  async hasSecondFactor(q: Queryable, userId: string): Promise<boolean> {
    return Boolean((await q.query('SELECT 1 FROM second_factors WHERE user_id = $1', [userId])).rowCount);
  }

  /**
   * Checks a code and uses it up. Commit the transaction whatever the answer is: a failure that is
   * rolled back would not be counted.
   */
  async useCode(tx: Queryable, userId: string, typed: string): Promise<CodeCheck> {
    const { rows } = await tx.query(
      `SELECT *, COALESCE(locked_until > NOW(), FALSE) AS locked,
         CASE WHEN failing_since > NOW() - INTERVAL '1 hour' THEN failures ELSE 0 END AS recent
       FROM second_factors WHERE user_id = $1 FOR UPDATE`,
      [userId]
    );
    const factor = rows[0];
    if (!factor) return 'wrong';
    if (factor['locked']) return 'locked';

    const code = typed.toUpperCase().replace(/[^A-Z0-9]/g, '');
    let step = Number(factor['last_step']);
    let ok: boolean;
    if (/^\d{6}$/.test(code)) {
      const found = matchingStep(fromBase32(this.key.open(`second-factor:${userId}`, String(factor['secret']))), code);
      ok = found !== undefined && found > step;
      if (ok) step = found!;
    } else {
      const used = await tx.query('DELETE FROM recovery_codes WHERE user_id = $1 AND code_mac = $2', [userId, this.recoveryMac(userId, code)]);
      ok = Boolean(used.rowCount);
      if (ok) await this.audit.record(userId, 'account.recovery_code_used', undefined, tx);
    }
    if (ok) {
      await tx.query('UPDATE second_factors SET last_step = $2, failures = 0, locks = 0, failing_since = NULL WHERE user_id = $1', [userId, step]);
      return 'ok';
    }
    if (Number(factor['recent']) + 1 < MAX_FAILURES) {
      await tx.query(
        `UPDATE second_factors SET failures = $2::int + 1, failing_since = CASE WHEN $2::int = 0 THEN NOW() ELSE failing_since END
         WHERE user_id = $1`,
        [userId, factor['recent']]
      );
    } else {
      await tx.query(
        `UPDATE second_factors SET failures = 0, failing_since = NULL, locks = locks + 1,
           locked_until = NOW() + make_interval(hours => LEAST(24, POWER(2, LEAST(locks, 5)))::int)
         WHERE user_id = $1`,
        [userId]
      );
      this.mail.tell(userId, 'Many wrong codes', 'Somebody entered your right password, but ten wrong codes. Codes are locked for some hours.');
    }
    await this.audit.record(userId, 'second_factor.failed', undefined, tx);
    return 'wrong';
  }

  private recoveryMac(userId: string, code: string): string {
    return this.key.mac(`recovery-code:${userId}`, code.replace(/-/g, ''));
  }

  private newRecoveryCodes(): string[] {
    return Array.from({ length: RECOVERY_CODES }, () => {
      // One without letters would look like a code from the app
      for (;;) {
        const code = readableCode(2);
        if (/[A-Z]/.test(code)) return code;
      }
    });
  }

  private async saveRecoveryCodes(tx: Queryable, userId: string, codes: string[]): Promise<void> {
    await tx.query('DELETE FROM recovery_codes WHERE user_id = $1', [userId]);
    await tx.query('INSERT INTO recovery_codes (user_id, code_mac) SELECT $1, unnest($2::text[])', [
      userId,
      codes.map((c) => this.recoveryMac(userId, c))
    ]);
  }

  /** Changes nothing yet. If a second factor is on, it keeps working until `finishSecondFactor`. */
  async startSecondFactor({ userId, username }: ActiveSession): Promise<SecondFactorSetup> {
    const secret = toBase32(crypto.randomBytes(20));
    const recoveryCodes = this.newRecoveryCodes();
    const sealed = this.key.seal(`second-factor-setup:${userId}`, JSON.stringify({ secret, recoveryCodes }));
    const ticket = await this.db.tx(async (tx) => {
      await this.tickets.drop(tx, 'second_factor_setup', userId);
      return this.tickets.issue(tx, 'second_factor_setup', userId, sealed);
    });
    const label = encodeURIComponent(`${PRODUCT}:${username}`);
    const uri = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(PRODUCT)}`;
    return { ticket, secret, uri, recoveryCodes };
  }

  async finishSecondFactor(session: ActiveSession, body: unknown): Promise<void> {
    const { userId } = session;
    const input = SecondFactorSchema.parse(body);
    await this.db.tx(async (tx) => {
      await this.sessions.hold(tx, session);
      await this.key.assertCurrent(tx);
      const ticket = await this.tickets.peek(tx, 'second_factor_setup', input.ticket);
      if (!ticket || ticket.userId !== userId) conflict('EXPIRED', 'This took too long. Start again.');
      const setup = JSON.parse(this.key.open(`second-factor-setup:${userId}`, ticket.data)) as {
        secret: string;
        recoveryCodes: string[];
      };
      const step = matchingStep(fromBase32(setup.secret), input.code.replace(/\s/g, ''));
      // Whoever sets this up knows the secret, so there is nothing to guess and nothing to count.
      if (step === undefined) refuseCode('wrong');
      await this.tickets.take(tx, 'second_factor_setup', input.ticket);
      await tx.query(
        `INSERT INTO second_factors (user_id, secret, last_step) VALUES ($1, $2, $3)
         ON CONFLICT (user_id) DO UPDATE SET secret = EXCLUDED.secret, last_step = EXCLUDED.last_step,
           failures = 0, locks = 0, failing_since = NULL, locked_until = NULL`,
        [userId, this.key.seal(`second-factor:${userId}`, setup.secret), step]
      );
      await this.saveRecoveryCodes(tx, userId, setup.recoveryCodes);
      await this.audit.record(userId, 'account.second_factor_on', undefined, tx);
    });
    this.mail.tell(userId, 'Second factor turned on', 'Signing in to your account now also needs a code from your authenticator app.');
  }

  async stopSecondFactor(session: ActiveSession): Promise<void> {
    const { userId } = session;
    const changed = await this.db.tx(async (tx) => {
      await this.sessions.hold(tx, session);
      const { rowCount } = await tx.query('DELETE FROM second_factors WHERE user_id = $1', [userId]);
      if (rowCount) await this.audit.record(userId, 'account.second_factor_off', undefined, tx);
      return rowCount;
    });
    if (changed) this.mail.tell(userId, 'Second factor turned off', 'Your password alone now opens your account.');
  }

  /** The old codes keep working until the person has saved the new ones. */
  async startRecoveryCodes({ userId }: ActiveSession): Promise<NewRecoveryCodes> {
    const recoveryCodes = this.newRecoveryCodes();
    const ticket = await this.db.tx(async (tx) => {
      if (!(await this.hasSecondFactor(tx, userId))) conflict('NO_SECOND_FACTOR', 'Turn on the second factor first.');
      await this.tickets.drop(tx, 'recovery_codes', userId);
      return this.tickets.issue(tx, 'recovery_codes', userId, this.key.seal(`recovery-codes:${userId}`, JSON.stringify(recoveryCodes)));
    });
    return { ticket, recoveryCodes };
  }

  async finishRecoveryCodes(session: ActiveSession, body: unknown): Promise<void> {
    const { userId } = session;
    const input = TicketOnlySchema.parse(body);
    await this.db.tx(async (tx) => {
      await this.sessions.hold(tx, session);
      const ticket = await this.tickets.take(tx, 'recovery_codes', input.ticket);
      if (!ticket || ticket.userId !== userId || !(await this.hasSecondFactor(tx, userId))) {
        conflict('EXPIRED', 'This took too long. Start again.');
      }
      await this.saveRecoveryCodes(tx, userId, JSON.parse(this.key.open(`recovery-codes:${userId}`, ticket.data)) as string[]);
      await this.audit.record(userId, 'account.recovery_codes_new', undefined, tx);
    });
  }

  // ── Passkeys. Each one asks for a fingerprint, a face or a PIN, so it stands for both factors. ──

  private needPasskeys(): void {
    if (!this.passkeysAvailable) conflict('PASSKEYS_UNAVAILABLE', 'Passkeys need a server name with HTTPS.');
  }

  async askForPasskey(): Promise<PasskeyRequest> {
    this.needPasskeys();
    const options = await generateAuthenticationOptions({ rpID: this.rpID, userVerification: 'required' });
    const ticket = await this.db.tx((tx) => this.tickets.issue(tx, 'passkey', null, options.challenge));
    return { ticket, options };
  }

  /** Checks the answer. The passkey counts only after `usePasskey` in the transaction that relies on it. */
  async checkPasskey(body: unknown): Promise<UsedPasskey> {
    this.needPasskeys();
    const { ticket, answer } = PasskeySignInSchema.parse(body);
    const refuse = () => fail(HttpStatus.FORBIDDEN, 'PASSKEY_REFUSED', 'This passkey does not open an account here.');
    const challenge = await this.db.tx((tx) => this.tickets.take(tx, 'passkey', ticket));
    if (!challenge) return refuse();
    const [r] = await this.db.query('SELECT * FROM passkeys WHERE credential_id = $1', [answer.id]);
    if (!r) return refuse();
    try {
      const { verified, authenticationInfo } = await verifyAuthenticationResponse({
        response: answer as unknown as AuthenticationResponseJSON,
        expectedChallenge: challenge.data,
        expectedOrigin: this.config.webOrigin,
        expectedRPID: this.rpID,
        requireUserVerification: true,
        credential: {
          id: String(r['credential_id']),
          publicKey: new Uint8Array(Buffer.from(String(r['public_key']), 'base64url')),
          counter: Number(r['counter'])
        }
      });
      if (!verified) return refuse();
      return { id: String(r['id']), userId: String(r['user_id']), counter: authenticationInfo.newCounter };
    } catch (err) {
      this.logger.warn(`A passkey was refused: ${err instanceof Error ? err.message : 'unknown reason'}`);
      return refuse();
    }
  }

  /** False if the passkey was removed or used a moment ago. */
  async usePasskey(tx: Queryable, passkey: UsedPasskey): Promise<boolean> {
    const { rowCount } = await tx.query(
      `UPDATE passkeys SET counter = $2, last_used_at = NOW()
       WHERE id = $1 AND user_id = $3 AND (counter < $2 OR (counter = 0 AND $2 = 0))`,
      [passkey.id, passkey.counter, passkey.userId]
    );
    return Boolean(rowCount);
  }

  async listPasskeys(userId: string): Promise<Passkey[]> {
    const rows = await this.db.query('SELECT id, name, created_at, last_used_at FROM passkeys WHERE user_id = $1 ORDER BY created_at', [
      userId
    ]);
    return rows.map((r) => ({
      id: String(r['id']),
      name: String(r['name']),
      createdAt: (r['created_at'] as Date).toISOString(),
      lastUsedAt: r['last_used_at'] ? (r['last_used_at'] as Date).toISOString() : null
    }));
  }

  async startPasskey({ userId, username }: ActiveSession): Promise<PasskeyRequest> {
    this.needPasskeys();
    const known = await this.db.query('SELECT credential_id, transports FROM passkeys WHERE user_id = $1', [userId]);
    if (known.length >= MAX_PASSKEYS) conflict('TOO_MANY_PASSKEYS', 'Remove a passkey first.');
    const options = await generateRegistrationOptions({
      rpName: PRODUCT,
      rpID: this.rpID,
      userName: username,
      userDisplayName: username,
      userID: new Uint8Array(Buffer.from(userId.replace(/-/g, ''), 'hex')),
      attestationType: 'none',
      excludeCredentials: known.map((k) => ({
        id: String(k['credential_id']),
        transports: String(k['transports']).split(',').filter(Boolean)
      })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' }
    });
    const ticket = await this.db.tx((tx) => this.tickets.issue(tx, 'passkey_setup', userId, options.challenge));
    return { ticket, options };
  }

  async addPasskey(session: ActiveSession, body: unknown): Promise<void> {
    const { userId } = session;
    this.needPasskeys();
    const { ticket, name, answer } = AddPasskeySchema.parse(body);
    const refuse = () => fail(HttpStatus.BAD_REQUEST, 'PASSKEY_REFUSED', 'The passkey could not be checked. Try again.');
    const challenge = await this.db.tx((tx) => this.tickets.take(tx, 'passkey_setup', ticket));
    if (challenge?.userId !== userId) return refuse();
    const result = await verifyRegistrationResponse({
      response: answer as unknown as RegistrationResponseJSON,
      expectedChallenge: challenge.data,
      expectedOrigin: this.config.webOrigin,
      expectedRPID: this.rpID,
      requireUserVerification: true
    }).catch(() => null);
    if (!result?.verified) return refuse();
    const { credential } = result.registrationInfo;
    await this.db.tx(async (tx) => {
      await this.sessions.hold(tx, session);
      const { rows } = await tx.query('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = $1', [userId]);
      if (Number(rows[0]!['n']) >= MAX_PASSKEYS) conflict('TOO_MANY_PASSKEYS', 'Remove a passkey first.');
      const { rowCount } = await tx.query(
        `INSERT INTO passkeys (user_id, credential_id, public_key, counter, transports, name)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (credential_id) DO NOTHING`,
        [
          userId,
          credential.id,
          Buffer.from(credential.publicKey).toString('base64url'),
          credential.counter,
          (credential.transports ?? []).join(','),
          name
        ]
      );
      if (!rowCount) conflict('PASSKEY_KNOWN', 'This passkey is already in use.');
      await this.audit.record(userId, 'account.passkey_added', name, tx);
    });
    this.mail.tell(userId, 'Passkey added', `The passkey "${name}" can now open your account.`);
  }

  async removePasskey(session: ActiveSession, id: string): Promise<void> {
    const { userId } = session;
    if (!UUID.test(id)) notFound('This passkey does not exist.');
    await this.db.tx(async (tx) => {
      await this.sessions.hold(tx, session);
      const { rows } = await tx.query('DELETE FROM passkeys WHERE id = $1 AND user_id = $2 RETURNING name', [id, userId]);
      if (!rows[0]) notFound('This passkey does not exist.');
      await this.audit.record(userId, 'account.passkey_removed', String(rows[0]['name']), tx);
    });
  }
}

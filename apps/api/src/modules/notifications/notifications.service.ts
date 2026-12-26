import { Inject, Injectable } from '@nestjs/common';
import {
  NOTICE_KINDS,
  NotificationSettingsSchema,
  type Notification,
  type NotificationList,
  type NotificationSettings,
  type NoticeKind,
  ReadNotificationsSchema,
  type UserRole
} from '@dainas/shared-types';
import { notFound } from '../../common/errors';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database, type Queryable } from '../../database/database.service';
import { MailService } from '../mail/mail.service';

type Row = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** What holds for people who have not chosen. */
const DEFAULTS: Record<NoticeKind, { inApp: boolean; mail: boolean }> = {
  share: { inApp: true, mail: false },
  workspace: { inApp: true, mail: false },
  backup: { inApp: true, mail: true }
};
const KEPT = "INTERVAL '90 days'";
/** Older ones are not looked at. */
const MOST = 200;
const SHOWN = 100;
/** Somebody who shares a hundred things should not send a hundred mails. */
const MAIL_PAUSE = "INTERVAL '15 minutes'";

/** `u` are the people. True where they have not switched it off. */
const wants = (kind: NoticeKind, way: 'in_app' | 'mail') =>
  `COALESCE((SELECT p.${way} FROM notification_settings p WHERE p.user_id = u.id AND p.kind = '${kind}'), ${DEFAULTS[kind][way === 'mail' ? 'mail' : 'inApp']})`;

/**
 * What somebody should hear about. A notice names the share or the workspace, never a copy of its name:
 * when the access ends, it is gone too, and nobody reads what they may not see any more.
 */
@Injectable()
export class NotificationsService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Database) private readonly db: Database,
    @Inject(MailService) private readonly mail: MailService
  ) {}

  // ── Telling ──

  /** Inside the transaction that shares. Call what it gives back after the commit. */
  async shared(tx: Queryable, shareId: string): Promise<() => void> {
    const { rows } = await tx.query(
      `WITH told AS (
         SELECT u.id FROM shares h JOIN nodes n ON n.id = h.node_id JOIN users u ON u.disabled_at IS NULL AND u.id <> h.created_by
           AND (u.id = h.user_id OR EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = h.space_id AND m.user_id = u.id))
           AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = n.space_id AND m.user_id = u.id)
         WHERE h.id = $1 AND h.kind <> 'link'
       ), added AS (
         INSERT INTO notifications (user_id, kind, share_id) SELECT u.id, 'share', $1 FROM told u WHERE ${wants('share', 'in_app')} ON CONFLICT DO NOTHING
       ) SELECT id FROM told`,
      [shareId]
    );
    const names = (await tx.query('SELECT n.name, b.display_name AS by FROM shares h JOIN nodes n ON n.id = h.node_id JOIN users b ON b.id = h.created_by WHERE h.id = $1', [shareId])).rows[0] as Row;
    return () => this.write('share', rows.map((r) => String(r['id'])), 'Something was shared with you', `${String(names['by'])} shared “${String(names['name'])}” with you.`, '/shared');
  }

  /** Inside the transaction that adds somebody. */
  async joined(tx: Queryable, userId: string, spaceId: string, by: string): Promise<() => void> {
    if (userId === by) return () => undefined;
    await tx.query(
      `INSERT INTO notifications (user_id, kind, space_id, by_user) SELECT u.id, 'workspace', $2, $3 FROM users u WHERE u.id = $1 AND ${wants('workspace', 'in_app')}
       ON CONFLICT (user_id, space_id) DO UPDATE SET by_user = EXCLUDED.by_user, created_at = NOW(), read_at = NULL`,
      [userId, spaceId, by]
    );
    const { rows } = await tx.query('SELECT s.name, u.display_name AS by FROM spaces s, users u WHERE s.id = $1 AND u.id = $2', [spaceId, by]);
    return () => this.write('workspace', [userId], 'You are in a workspace', `${String(rows[0]!['by'])} added you to “${String(rows[0]!['name'])}”.`, `/w/${spaceId}/files`);
  }

  /** Of the same topic only the newest is kept. */
  async administrators(topic: string, title: string, text: string): Promise<void> {
    await this.db.query(
      `INSERT INTO notifications (user_id, kind, topic, title, text) SELECT u.id, 'backup', $1, $2, $3 FROM users u
         WHERE u.role = 'admin' AND u.disabled_at IS NULL AND ${wants('backup', 'in_app')}
       ON CONFLICT (user_id, topic) DO UPDATE SET title = EXCLUDED.title, text = EXCLUDED.text, created_at = NOW(), read_at = NULL`,
      [topic, title, text]
    );
    const rows = await this.db.query(`SELECT email FROM users u WHERE role = 'admin' AND disabled_at IS NULL AND email IS NOT NULL AND ${wants('backup', 'mail')}`);
    for (const r of rows) {
      this.mail.inBackground(async () => {
        if (await this.mail.isReady()) await this.mail.send(String(r['email']), title, `${text}\n\nMore: Administration, Backup.`);
      });
    }
  }

  private write(kind: NoticeKind, userIds: string[], subject: string, text: string, path: string): void {
    if (!userIds.length) return;
    this.mail.inBackground(async () => {
      if (!(await this.mail.isReady())) return;
      // Only who has asked for it. Claimed in one step, so that two at the same moment send one mail.
      const rows = await this.db.query(
        `UPDATE notification_settings p SET mailed_at = NOW() FROM users u
         WHERE u.id = p.user_id AND p.user_id = ANY($1::uuid[]) AND p.kind = $2 AND p.mail AND u.email IS NOT NULL AND u.disabled_at IS NULL
           AND (p.mailed_at IS NULL OR p.mailed_at NOT BETWEEN NOW() - ${MAIL_PAUSE} AND NOW()) RETURNING u.email`,
        [userIds, kind]
      );
      for (const r of rows) {
        await this.mail
          .send(String(r['email']), subject, `${text}\n\nOpen: ${this.config.webOrigin}${path}\n\nIf there is more within a quarter of an hour, it is only listed on the server. You can turn these mails off under Settings, Notifications.`)
          .catch(() => undefined); // Written to the log there. The others still get theirs.
      }
    });
  }

  // ── Reading ──

  /** Only what still holds: the access is there, the item is not in the trash, the role has not changed. */
  async list(userId: string, role: UserRole): Promise<NotificationList> {
    const rows = await this.db.query(
      `SELECT x.*, h.rights, h.space_id AS through_id, t.name AS through, n.id AS node_id, n.name AS item_name, n.kind AS item_kind,
         s.name AS space_name, b.display_name AS by_name
       FROM (SELECT * FROM notifications WHERE user_id = $1 AND created_at > NOW() - ${KEPT} ORDER BY created_at DESC, id LIMIT ${MOST}) x
         LEFT JOIN shares h ON h.id = x.share_id LEFT JOIN nodes n ON n.id = h.node_id LEFT JOIN spaces t ON t.id = h.space_id
         LEFT JOIN spaces s ON s.id = x.space_id LEFT JOIN users b ON b.id = COALESCE(h.created_by, x.by_user)
       WHERE CASE x.kind
         WHEN 'share' THEN (h.expires_at IS NULL OR h.expires_at > NOW())
           AND (h.user_id = $1 OR EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = h.space_id AND m.user_id = $1))
           AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = n.space_id AND m.user_id = $1)
           AND NOT EXISTS (WITH RECURSIVE a AS (SELECT n.id, n.parent_id, n.trashed_at, n.purged_at
             UNION ALL SELECT p.id, p.parent_id, p.trashed_at, p.purged_at FROM nodes p JOIN a ON p.id = a.parent_id)
             SELECT 1 FROM a WHERE a.trashed_at IS NOT NULL OR a.purged_at IS NOT NULL)
         WHEN 'workspace' THEN EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = x.space_id AND m.user_id = $1)
         ELSE $2 END
       ORDER BY x.created_at DESC, x.id`,
      [userId, role === 'admin']
    );
    return { items: rows.slice(0, SHOWN).map(toNotification), unread: rows.filter((r) => r['read_at'] === null).length };
  }

  async read(userId: string, body: unknown): Promise<void> {
    const { ids } = ReadNotificationsSchema.parse(body);
    await this.db.query('UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND id = ANY($2::uuid[]) AND read_at IS NULL', [userId, ids]);
  }

  async remove(userId: string, id: string): Promise<void> {
    const gone = UUID.test(id) ? await this.db.query('DELETE FROM notifications WHERE user_id = $1 AND id = $2 RETURNING 1', [userId, id]) : [];
    if (!gone.length) notFound('This notification does not exist any more.');
  }

  async cleanUp(): Promise<void> {
    await this.db.query(`DELETE FROM notifications WHERE created_at < NOW() - ${KEPT}`);
  }

  // ── Settings ──

  async settings(userId: string, role: UserRole): Promise<NotificationSettings> {
    const saved = await this.db.query('SELECT kind, in_app, mail FROM notification_settings WHERE user_id = $1', [userId]);
    const [person] = await this.db.query('SELECT email FROM users WHERE id = $1', [userId]);
    return {
      kinds: NOTICE_KINDS.filter((kind) => kind !== 'backup' || role === 'admin').map((kind) => {
        const own = saved.find((r) => r['kind'] === kind);
        return { kind, inApp: own ? Boolean(own['in_app']) : DEFAULTS[kind].inApp, mail: own ? Boolean(own['mail']) : DEFAULTS[kind].mail };
      }),
      mailWorks: await this.mail.isReady(),
      hasAddress: Boolean(person?.['email'])
    };
  }

  async save(userId: string, role: UserRole, body: unknown): Promise<NotificationSettings> {
    const { kind, inApp, mail } = NotificationSettingsSchema.parse(body);
    await this.db.query(
      `INSERT INTO notification_settings (user_id, kind, in_app, mail) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, kind) DO UPDATE SET in_app = EXCLUDED.in_app, mail = EXCLUDED.mail`,
      [userId, kind, inApp, mail]
    );
    return this.settings(userId, role);
  }
}

function toNotification(r: Row): Notification {
  const kind = r['kind'] as NoticeKind;
  const about = { id: String(r['id']), createdAt: (r['created_at'] as Date).toISOString(), read: r['read_at'] !== null, by: (r['by_name'] as string | null) ?? null };
  if (kind === 'share') {
    return {
      ...about, kind, shareId: String(r['share_id']), rights: r['rights'] as 'view' | 'edit', through: (r['through'] as string | null) ?? null,
      item: { id: String(r['node_id']), name: String(r['item_name']), kind: r['item_kind'] as 'file' | 'folder' }
    };
  }
  if (kind === 'workspace') return { ...about, kind, workspace: { id: String(r['space_id']), name: String(r['space_name']) } };
  return { ...about, kind, title: String(r['title']), text: String(r['text']) };
}

import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { AuditQuery } from '@dainas/cloud-sdk';
import type { AuditEvent } from '@dainas/shared-types';
import { StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatFull } from '../../core/format';

const TEXTS: Record<string, string> = {
  'server.set_up': 'Set up the server',
  sign_in: 'Signed in',
  'sign_in.failed': 'Failed sign-in',
  sign_out: 'Signed out',
  'account.password_changed': 'Changed the password',
  'account.name_changed': 'Changed the own name',
  'account.switched': 'Switched to this account',
  'account.email_changed': 'Changed the mail address',
  'account.email_removed': 'Removed the mail address',
  'account.password_reset': 'Set a new password by mail',
  'account.reset_requested': 'Asked for a password link',
  'account.reset_on_server': 'Account reset on the server machine',
  'account.second_factor_on': 'Turned on the second factor',
  'account.second_factor_off': 'Turned off the second factor',
  'account.recovery_code_used': 'Used a recovery code',
  'account.recovery_codes_new': 'Made new recovery codes',
  'account.passkey_added': 'Added a passkey',
  'account.passkey_removed': 'Removed a passkey',
  'second_factor.failed': 'Wrong code after a right password',
  'mail.changed': 'Changed the mail server',
  'mail.verified': 'Mail server works',
  'calendar.mail': 'Invitations sent',
  'backup.created': 'Backup made',
  'backup.failed': 'Backup did not work',
  'backup.checked': 'Backup checked',
  'backup.check.failed': 'Backup is damaged',
  'backup.check.not_done': 'Check of a backup did not work',
  'backup.disk_chosen': 'Chose the place for backups',
  'backup.key_made': 'Made a recovery key',
  'backup.key_confirmed': 'Confirmed the recovery key',
  'restore.copy_made': 'Restored a backup into a copy',
  'restore.tested': 'Restore test passed',
  'restore.test.failed': 'Restore test did not work',
  'restore.copy_deleted': 'Deleted the restored copy',
  'restore.replaced_deleted': 'Deleted the replaced server',
  'restore.changes_listed': 'Looked at changes since a backup',
  'server.replaced': 'Replaced the server',
  'files.repaired': 'Repaired files from the backup',
  'backup.settings': 'Changed the backup schedule',
  'server.opened_after_restore': 'Opened the server after a restore',
  'server.key_replaced': 'Server key replaced on the server machine',
  'user.created': 'Added a person',
  'user.changed': 'Changed a person',
  'user.password_set': 'Set a new password for a person',
  'user.second_factor_off': 'Turned off the second factor of a person',
  'user.removed': 'Removed a person',
  'audit.exported': 'Exported the audit log',
  'server.setup_finished': 'Finished the setup steps',
  'device.connected': 'Connected a device',
  'device.revoked': 'Signed out a device',
  'mailbox.connected': 'Connected a mailbox',
  'mailbox.changed': 'Changed a mailbox',
  'mailbox.removed': 'Disconnected a mailbox',
  'device.refused': 'Refused a device',
  'workspace.created': 'Created a workspace',
  'workspace.changed': 'Changed a workspace',
  'workspace.deleted': 'Deleted a workspace',
  'workspace.member_added': 'Added a member',
  'workspace.member_changed': 'Changed the role of a member',
  'workspace.member_removed': 'Removed a member',
  'workspace.left': 'Left a workspace',
  'workspace.owner_named': 'Named a workspace owner',
  'files.moved': 'Moved files to another space',
  'files.deleted_for_good': 'Deleted files for good'
};
const PAGE = 100;

@Component({
  selector: 'app-audit',
  standalone: true,
  imports: [FormsModule, StatusBadgeComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <h1>Audit log</h1>
        <a class="btn btn-secondary" [href]="exportUrl()" download>Export</a>
      </div>
      <form class="filters" (ngSubmit)="apply()">
        <div class="form-field grow">
          <label for="audit-search">Person, target or address</label>
          <input id="audit-search" name="audit-search" type="search" class="form-input" [(ngModel)]="search" />
        </div>
        <div class="form-field">
          <label for="audit-action">Action</label>
          <select id="audit-action" name="audit-action" class="form-input" [(ngModel)]="action">
            <option value="">All actions</option>
            @for (a of actions; track a.id) {
              <option [value]="a.id">{{ a.text }}</option>
            }
          </select>
        </div>
        <label class="check"><input type="checkbox" name="audit-failed" [(ngModel)]="failed" /> Only failed</label>
        <button type="submit" class="btn btn-secondary">Filter</button>
      </form>
      @if (error()) {
        <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
      }
      <ul class="surface-card rows">
        @for (e of events(); track e.id) {
          <li>
            <div class="text">
              <strong>{{ textOf(e) }}</strong>
              <small>{{ e.user ?? 'Not signed in' }}{{ e.target ? ' · ' + e.target : '' }}{{ e.address ? ' · ' + e.address : '' }}</small>
            </div>
            @if (e.failed) {
              <dainas-status-badge tone="danger">Failed</dainas-status-badge>
            }
            <time [attr.datetime]="e.at">{{ timeOf(e) }}</time>
          </li>
        } @empty {
          <li class="none">{{ loaded() ? 'Nothing matches.' : error() ? 'This could not be loaded.' : 'Loading…' }}</li>
        }
      </ul>
      @if (more()) {
        <div><button type="button" class="btn btn-secondary" (click)="load()">Show older</button></div>
      }
    </div>
  `,
  styles: ['time { color: var(--dainas-text-muted); font-size: 0.85rem; } .filters { display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: flex-end; } .grow { flex: 1 1 14rem; }']
})
export class AuditComponent {
  private readonly state = inject(CloudStateService);
  readonly events = signal<AuditEvent[]>([]);
  readonly more = signal(false);
  readonly error = signal<string | null>(null);

  readonly loaded = signal(false);
  readonly actions = Object.entries(TEXTS)
    .map(([id, text]) => ({ id, text }))
    .sort((a, b) => a.text.localeCompare(b.text));
  search = '';
  action = '';
  failed = false;
  /** What the list shows now, not what is typed at the moment. */
  private readonly filter = signal<AuditQuery>({});
  readonly exportUrl = computed(() => this.state.client.auditExportUrl(this.filter()));

  constructor() {
    void this.load();
  }

  apply(): Promise<void> {
    this.filter.set({ search: this.search, action: this.action, failed: this.failed });
    this.events.set([]);
    this.loaded.set(false);
    return this.load();
  }

  private asked: { filter: AuditQuery; before: AuditEvent['id'] | undefined } | null = null;
  async load(): Promise<void> {
    const filter = this.filter();
    const before = this.events().at(-1)?.id;
    if (this.asked?.filter === filter && this.asked.before === before) return; // Pressed twice
    const asked = (this.asked = { filter, before });
    this.error.set(null);
    try {
      const next = await this.state.client.listAudit({ ...filter, ...(before ? { before } : {}) });
      if (filter !== this.filter()) return; // Another filter was chosen meanwhile
      this.events.update((all) => [...all, ...next]);
      this.more.set(next.length === PAGE);
      this.loaded.set(true);
    } catch (err) {
      if (filter === this.filter()) this.error.set(this.state.errorText(err));
    } finally {
      if (this.asked === asked) this.asked = null;
    }
  }

  textOf(e: AuditEvent): string {
    return TEXTS[e.action] ?? e.action;
  }

  timeOf(e: AuditEvent): string {
    return formatFull(e.at);
  }
}

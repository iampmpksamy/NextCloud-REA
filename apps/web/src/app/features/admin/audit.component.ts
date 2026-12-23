import { Component, inject, signal } from '@angular/core';
import type { AuditEvent } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';

const TEXTS: Record<string, string> = {
  'server.set_up': 'Set up the server',
  sign_in: 'Signed in',
  'sign_in.failed': 'Failed sign-in',
  sign_out: 'Signed out',
  'account.password_changed': 'Changed the password',
  'user.created': 'Added a person',
  'user.changed': 'Changed a person',
  'device.connected': 'Connected a device',
  'device.revoked': 'Signed out a device',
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
  template: `
    <div class="page-stack">
      <h1>Audit log</h1>
      @if (error()) {
        <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
      }
      <ul class="surface-card rows">
        @for (e of events(); track e.id) {
          <li>
            <div class="text">
              <strong>{{ textOf(e) }}</strong>
              <small>{{ e.user ?? 'Unknown person' }}{{ e.target ? ' · ' + e.target : '' }}</small>
            </div>
            <time [attr.datetime]="e.at">{{ timeOf(e) }}</time>
          </li>
        }
      </ul>
      @if (more()) {
        <div><button type="button" class="btn btn-secondary" (click)="load()">Show older</button></div>
      }
    </div>
  `,
  styles: ['time { color: var(--dainas-text-muted); font-size: 0.85rem; }']
})
export class AuditComponent {
  private readonly state = inject(CloudStateService);
  readonly events = signal<AuditEvent[]>([]);
  readonly more = signal(false);
  readonly error = signal<string | null>(null);

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    try {
      const next = await this.state.client.listAudit(this.events().at(-1)?.id);
      this.events.update((all) => [...all, ...next]);
      this.more.set(next.length === PAGE);
    } catch (err) {
      this.error.set(this.state.errorText(err));
    }
  }

  textOf(e: AuditEvent): string {
    return TEXTS[e.action] ?? e.action;
  }

  timeOf(e: AuditEvent): string {
    return new Date(e.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }
}

import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { AdminUser, UpdateUser, UserRole } from '@dainas/shared-types';
import { StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes, formatWhen } from '../../core/format';
import { DialogComponent } from '../files/dialog.component';

const GB = 1000 ** 3;

@Component({
  selector: 'app-people',
  standalone: true,
  imports: [FormsModule, StatusBadgeComponent, DialogComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <h1>People</h1>
        <button type="button" class="btn btn-primary" (click)="open(null)">Add person</button>
      </div>
      <div aria-live="polite">
        @if (message(); as m) {
          <div class="alert-banner" [attr.data-tone]="m.tone"><span>{{ m.text }}</span></div>
        }
      </div>
      <ul class="surface-card rows">
        @for (u of users(); track u.id) {
          <li>
            <div class="text">
              <strong>{{ u.displayName }}</strong>
              <small>
                {{ u.username }} · {{ bytes(u.usedBytes) }}{{ u.quotaBytes === null ? '' : ' of ' + bytes(u.quotaBytes) }} ·
                {{ u.lastSeenAt ? 'last seen ' + when(u.lastSeenAt) : 'not signed in' }}
              </small>
            </div>
            @if (u.disabled) {
              <dainas-status-badge tone="warning">Disabled</dainas-status-badge>
            } @else if (u.role === 'admin') {
              <dainas-status-badge tone="accent">Administrator</dainas-status-badge>
            }
            <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Edit ' + u.displayName" (click)="open(u)">Edit</button>
          </li>
        } @empty {
          <li class="none">Loading…</li>
        }
      </ul>
    </div>

    @if (editing(); as e) {
      <app-dialog [heading]="e.user ? 'Edit ' + e.user.username : 'Add person'" (closed)="editing.set(null)">
        <form (ngSubmit)="save()">
          @if (!e.user) {
          <div class="form-field">
            <label for="person-username">Username</label>
            <input id="person-username" name="person-username" type="text" class="form-input" autocomplete="off" [(ngModel)]="username" required aria-describedby="person-username-hint" />
            <span class="field-hint" id="person-username-hint">Cannot be changed later.</span>
          </div>
          }
          <div class="form-field">
            <label for="person-name">Name</label>
            <input id="person-name" name="person-name" type="text" class="form-input" autocomplete="off" [(ngModel)]="displayName" required />
          </div>
          <div class="form-field">
            <label for="person-password">{{ e.user ? 'New password (leave empty to keep it)' : 'First password' }}</label>
            <input id="person-password" name="password" type="password" class="form-input" autocomplete="new-password" minlength="10" [(ngModel)]="password" [required]="!e.user" aria-describedby="person-password-hint" />
            <span class="field-hint" id="person-password-hint">At least 10 characters. {{ e.user ? 'Also removes passkeys and the mail address, in case a stranger added them.' : 'The person can change it in Settings.' }}</span>
          </div>
          <div class="form-field">
            <label for="person-role">Role</label>
            <select id="person-role" name="role" class="form-input" [(ngModel)]="role">
              <option value="member">Member</option>
              <option value="admin">Administrator</option>
            </select>
          </div>
          <div class="form-field">
            <label for="person-quota">Storage limit in GB</label>
            <input id="person-quota" name="quota" type="number" min="0" step="any" class="form-input" [(ngModel)]="quota" aria-describedby="person-quota-hint" />
            <span class="field-hint" id="person-quota-hint">Empty means no limit.</span>
          </div>
          @if (e.user) {
            <label class="check"><input type="checkbox" name="disabled" [(ngModel)]="disabled" /> Disabled: cannot sign in, files are kept</label>
          }
        @if (error()) {
          <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
        }
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" (click)="editing.set(null)">Cancel</button>
            <button type="submit" class="btn btn-primary">{{ e.user ? 'Save' : 'Add' }}</button>
          </div>
        </form>
      </app-dialog>
    }
  `
})
export class PeopleComponent {
  private readonly state = inject(CloudStateService);
  readonly users = signal<AdminUser[]>([]);
  readonly message = signal<{ tone: 'success' | 'error'; text: string } | null>(null);
  readonly editing = signal<{ user: AdminUser | null } | null>(null);
  readonly error = signal<string | null>(null);
  username = '';
  displayName = '';
  password = '';
  role: UserRole = 'member';
  quota: number | null = null;
  disabled = false;
  readonly bytes = formatBytes;
  readonly when = formatWhen;

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.users.set(await this.state.client.listUsers());
    } catch (err) {
      this.message.set({ tone: 'error', text: this.state.errorText(err) });
    }
  }

  open(user: AdminUser | null): void {
    this.username = '';
    this.displayName = user?.displayName ?? '';
    this.password = '';
    this.role = user?.role ?? 'member';
    this.quota = user?.quotaBytes == null ? null : user.quotaBytes / GB;
    this.disabled = user?.disabled ?? false;
    this.error.set(null);
    this.editing.set({ user });
  }

  async save(): Promise<void> {
    const user = this.editing()?.user;
    const quotaBytes = this.quota === null ? null : Math.round(this.quota * GB);
    try {
      if (user) {
        // Only what changed, so the audit log says what really happened
        const change: UpdateUser = {};
        if (this.displayName !== user.displayName) change.displayName = this.displayName;
        if (this.role !== user.role) change.role = this.role;
        if (quotaBytes !== user.quotaBytes) change.quotaBytes = quotaBytes;
        if (this.disabled !== user.disabled) change.disabled = this.disabled;
        if (this.password) change.password = this.password;
        if (Object.keys(change).length) await this.state.client.updateUser(user.id, change);
      } else {
        await this.state.client.createUser({
          username: this.username,
          displayName: this.displayName,
          password: this.password,
          role: this.role,
          quotaBytes
        });
      }
      this.message.set({ tone: 'success', text: user ? 'Saved.' : `${this.displayName} can sign in now.` });
      this.editing.set(null);
      await this.load();
    } catch (err) {
      this.error.set(this.state.errorText(err));
    }
  }
}

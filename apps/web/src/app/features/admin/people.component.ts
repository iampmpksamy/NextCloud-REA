import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { AdminUser, UserRole } from '@dainas/shared-types';
import { StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes, formatWhen } from '../../core/format';
import { wrongNumber } from '../../core/number-fields';
import { DialogComponent } from '../files/dialog.component';

const GB = 1000 ** 3;
type Order = 'name' | 'role' | 'storage' | 'active';
const byName = (a: AdminUser, b: AdminUser) => a.displayName.localeCompare(b.displayName);
const ORDERS: Record<Order, (a: AdminUser, b: AdminUser) => number> = {
  name: byName,
  role: (a, b) => a.role.localeCompare(b.role) || byName(a, b),
  storage: (a, b) => b.usedBytes - a.usedBytes || byName(a, b),
  active: (a, b) => (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? '') || byName(a, b)
};

@Component({
  selector: 'app-people',
  standalone: true,
  imports: [FormsModule, RouterLink, StatusBadgeComponent, DialogComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>People</h1>
          <p class="page-subtitle">{{ users().length }} {{ users().length === 1 ? 'account' : 'accounts' }}</p>
        </div>
        <button type="button" class="btn btn-primary" (click)="open()">Add person</button>
      </div>
      <div aria-live="polite">
        @if (message(); as m) {
          <div class="alert-banner" [attr.data-tone]="m.tone"><span>{{ m.text }}</span></div>
        }
      </div>
      <div class="filters">
        <div class="form-field grow">
          <label for="people-search">Search people</label>
          <input id="people-search" type="search" class="form-input" [ngModel]="search()" (ngModelChange)="search.set($event)" />
        </div>
        <div class="form-field">
          <label for="people-role">Role</label>
          <select id="people-role" class="form-input" [ngModel]="onlyRole()" (ngModelChange)="onlyRole.set($event)">
            <option value="">All roles</option>
            <option value="admin">Administrator</option>
            <option value="member">Member</option>
          </select>
        </div>
        <div class="form-field">
          <label for="people-workspace">Workspace</label>
          <select id="people-workspace" class="form-input" [ngModel]="onlyWorkspace()" (ngModelChange)="onlyWorkspace.set($event)">
            <option value="">All workspaces</option>
            @for (w of workspaces(); track w) {
              <option [value]="w">{{ w }}</option>
            }
          </select>
        </div>
        <div class="form-field">
          <label for="people-order">Sort by</label>
          <select id="people-order" class="form-input" [ngModel]="order()" (ngModelChange)="order.set($event)">
            <option value="name">Name</option>
            <option value="role">Role</option>
            <option value="storage">Storage</option>
            <option value="active">Last active</option>
          </select>
        </div>
      </div>
      <ul class="surface-card rows" aria-label="People">
        @for (u of shown(); track u.id) {
          <li>
            <div class="text">
              <a [routerLink]="['/admin/people', u.id]"><strong>{{ u.displayName }}</strong></a>
              <small>
                {{ u.username }} · {{ bytes(u.usedBytes) }}{{ u.quotaBytes === null ? '' : ' of ' + bytes(u.quotaBytes) }} ·
                {{ u.lastSeenAt ? 'last active ' + when(u.lastSeenAt) : 'not signed in' }}{{ u.workspaces.length ? ' · ' + u.workspaces.join(', ') : '' }}
              </small>
            </div>
            @if (u.disabled) {
              <dainas-status-badge tone="warning">Disabled</dainas-status-badge>
            } @else if (u.role === 'admin') {
              <dainas-status-badge tone="accent">Administrator</dainas-status-badge>
            }
            <a class="btn btn-secondary btn-sm" [attr.aria-label]="'Edit ' + u.displayName" [routerLink]="['/admin/people', u.id]">Edit</a>
          </li>
        } @empty {
          <li class="none">{{ loaded() ? 'Nobody matches.' : failed() ? 'This could not be loaded.' : 'Loading…' }}</li>
        }
      </ul>
    </div>

    @if (adding()) {
      <app-dialog heading="Add person" (closed)="adding.set(false)">
        <form (ngSubmit)="save()">
          <div class="form-field">
            <label for="person-username">Username</label>
            <input id="person-username" name="person-username" type="text" class="form-input" autocomplete="off" [(ngModel)]="username" required aria-describedby="person-username-hint" />
            <span class="field-hint" id="person-username-hint">Cannot be changed later.</span>
          </div>
          <div class="form-field">
            <label for="person-name">Name</label>
            <input id="person-name" name="person-name" type="text" class="form-input" autocomplete="off" [(ngModel)]="displayName" required />
          </div>
          <div class="form-field">
            <label for="person-password">First password</label>
            <input id="person-password" name="password" type="password" class="form-input" autocomplete="new-password" minlength="10" [(ngModel)]="password" required aria-describedby="person-password-hint" />
            <span class="field-hint" id="person-password-hint">At least 10 characters. The person has to choose an own one when signing in.</span>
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
          @if (error()) {
            <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
          }
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" (click)="adding.set(false)">Cancel</button>
            <button type="submit" class="btn btn-primary" [disabled]="busy()">Add</button>
          </div>
        </form>
      </app-dialog>
    }
  `,
  styles: ['.filters { display: flex; flex-wrap: wrap; gap: 0.75rem; } .grow { flex: 1 1 14rem; }']
})
export class PeopleComponent {
  private readonly state = inject(CloudStateService);
  readonly users = signal<AdminUser[]>([]);
  readonly loaded = signal(false);
  readonly failed = signal(false);
  readonly message = signal<{ tone: 'success' | 'error'; text: string } | null>(
    history.state?.removed ? { tone: 'success', text: String(history.state.removed) } : null
  );
  readonly search = signal('');
  readonly onlyRole = signal('');
  readonly onlyWorkspace = signal('');
  readonly order = signal<Order>('name');
  readonly workspaces = computed(() => [...new Set(this.users().flatMap((u) => u.workspaces))].sort((a, b) => a.localeCompare(b)));
  readonly shown = computed(() => {
    const words = this.search().trim().toLowerCase();
    return this.users()
      .filter((u) => !words || [u.displayName, u.username, u.email ?? ''].some((t) => t.toLowerCase().includes(words)))
      .filter((u) => !this.onlyRole() || u.role === this.onlyRole())
      .filter((u) => !this.onlyWorkspace() || u.workspaces.includes(this.onlyWorkspace()))
      .sort(ORDERS[this.order()]);
  });
  readonly adding = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  username = '';
  displayName = '';
  password = '';
  role: UserRole = 'member';
  quota: number | null = null;
  readonly bytes = formatBytes;
  readonly when = formatWhen;

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.users.set(await this.state.client.listUsers());
      this.loaded.set(true);
    } catch (err) {
      this.failed.set(true);
      this.message.set({ tone: 'error', text: this.state.errorText(err) });
    }
  }

  open(): void {
    this.username = this.displayName = this.password = '';
    this.role = 'member';
    this.quota = null;
    this.error.set(null);
    this.adding.set(true);
  }

  async save(): Promise<void> {
    this.error.set(wrongNumber());
    if (this.error()) return;
    this.busy.set(true);
    try {
      await this.state.client.createUser({
        username: this.username,
        displayName: this.displayName,
        password: this.password,
        role: this.role,
        quotaBytes: this.quota === null ? null : Math.round(this.quota * GB)
      });
      this.message.set({ tone: 'success', text: `${this.displayName} can sign in now.` });
      this.adding.set(false);
      await this.load();
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}

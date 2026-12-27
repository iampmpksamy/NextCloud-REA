import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import type { CreateWorkspace, SpaceKind, SpaceRole } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes } from '../../core/format';
import { DialogComponent } from '../files/dialog.component';

export const ROLE_NAMES: Record<SpaceRole, string> = { owner: 'Owner', manager: 'Manager', member: 'Member' };
export const KIND_NAMES: Record<SpaceKind, string> = { personal: 'Personal', business: 'Business', family: 'Family or friends' };

@Component({
  selector: 'app-workspaces',
  standalone: true,
  imports: [FormsModule, RouterLink, DainasIconComponent, DialogComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>Workspaces</h1>
          <p class="page-subtitle">Files that belong to a group. They stay when somebody leaves.</p>
        </div>
        <button type="button" class="btn btn-primary" (click)="open()">New workspace</button>
      </div>
      <ul class="surface-card rows">
        @for (s of workspaces(); track s.id) {
          <li>
            <dainas-icon name="users" />
            <div class="text">
              <strong>{{ s.name }}</strong>
              <small>{{ kinds[s.kind] }} · {{ roles[s.role] }} · {{ bytes(s.usedBytes) }}{{ s.quotaBytes === null ? '' : ' of ' + bytes(s.quotaBytes) }}</small>
            </div>
            <a [routerLink]="state.linkTo(s.id)" class="btn btn-secondary btn-sm" [attr.aria-label]="'Files of ' + s.name">Files</a>
            <a [routerLink]="['/settings/workspaces', s.id]" class="btn btn-secondary btn-sm" [attr.aria-label]="'People in ' + s.name">People</a>
          </li>
        } @empty {
          <li class="none">{{ failed() ? 'This could not be loaded.' : !loaded() ? 'Loading…' : 'You are in no workspace yet.' }}</li>
        }
      </ul>
    </div>

    @if (creating()) {
      <app-dialog heading="New workspace" (closed)="creating.set(false)">
        <form (ngSubmit)="create()">
          <div class="form-field">
            <label for="workspace-name">Name</label>
            <input id="workspace-name" name="workspace-name" class="form-input" autocomplete="off" maxlength="100" [(ngModel)]="name" required />
          </div>
          <div class="form-field">
            <label for="workspace-kind">Kind</label>
            <select id="workspace-kind" name="workspace-kind" class="form-input" [(ngModel)]="kind">
              <option value="business">Business</option>
              <option value="family">Family or friends</option>
            </select>
          </div>
          @if (!state.isAdmin()) {
            <p>It starts with 1 GB. An administrator can change that.</p>
          }
          @if (error()) {
            <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
          }
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" (click)="creating.set(false)">Cancel</button>
            <button type="submit" class="btn btn-primary" [disabled]="busy()">Create workspace</button>
          </div>
        </form>
      </app-dialog>
    }
  `
})
export class WorkspacesComponent {
  readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  readonly workspaces = computed(() => this.state.spaces().filter((s) => s.kind !== 'personal'));
  readonly failed = signal(false);
  readonly loaded = signal(false);
  readonly creating = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  name = '';
  kind: CreateWorkspace['kind'] = 'business';
  readonly roles = ROLE_NAMES;
  readonly kinds = KIND_NAMES;
  readonly bytes = formatBytes;

  constructor() {
    void this.state.refreshSpaces().then(() => this.loaded.set(true), () => this.failed.set(true));
  }

  open(): void {
    this.name = '';
    this.error.set(null);
    this.creating.set(true);
  }

  async create(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const { id } = await this.state.client.createWorkspace({ name: this.name, kind: this.kind });
      this.creating.set(false);
      await this.state.refreshSpaces();
      await this.router.navigate(['/settings/workspaces', id]);
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}

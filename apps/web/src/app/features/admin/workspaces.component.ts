import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { AdminUpdateWorkspace, AdminWorkspace } from '@dainas/shared-types';
import { StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes } from '../../core/format';
import { wrongNumber } from '../../core/number-fields';
import { DialogComponent } from '../files/dialog.component';

const GB = 1000 ** 3;

@Component({
  selector: 'app-admin-workspaces',
  standalone: true,
  imports: [FormsModule, StatusBadgeComponent, DialogComponent],
  template: `
    <div class="page-stack">
      <div>
        <h1>Workspaces</h1>
        <p class="page-subtitle">You see names and sizes here, not the files.</p>
      </div>
      <div aria-live="polite">
        @if (message(); as m) {
          <div class="alert-banner" [attr.data-tone]="m.tone"><span>{{ m.text }}</span></div>
        }
      </div>
      <ul class="surface-card rows">
        @for (w of items(); track w.id) {
          <li>
            <div class="text">
              <strong>{{ w.name }}</strong>
              <small>
                {{ w.members }} {{ w.members === 1 ? 'person' : 'people' }} · {{ bytes(w.usedBytes) }}{{ w.quotaBytes === null ? '' : ' of ' + bytes(w.quotaBytes) }}
                {{ w.owners.length ? '· ' + w.owners.join(', ') : '' }}
              </small>
            </div>
            @if (!w.owners.length) {
              <dainas-status-badge tone="warning">No owner</dainas-status-badge>
            }
            <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Edit ' + w.name" (click)="open(w)">Edit</button>
          </li>
        } @empty {
          <li class="none">{{ loaded() ? 'There are no workspaces.' : failed() ? 'This could not be loaded.' : 'Loading…' }}</li>
        }
      </ul>
    </div>

    @if (editing(); as w) {
      <app-dialog [heading]="'Edit ' + w.name" (closed)="editing.set(null)">
        <form (ngSubmit)="save(w)">
          <div class="form-field">
            <label for="space-quota">Storage limit in GB</label>
            <input id="space-quota" name="space-quota" type="number" min="0" step="any" class="form-input" [(ngModel)]="quota" aria-describedby="space-quota-hint" />
            <span class="field-hint" id="space-quota-hint">Empty means no limit.</span>
          </div>
          <div class="form-field">
            <label for="space-owner">Add an owner</label>
            <input id="space-owner" name="space-owner" class="form-input" autocomplete="off" [(ngModel)]="owner" aria-describedby="space-owner-hint" />
            <span class="field-hint" id="space-owner-hint">Username. This person sees all files of the workspace. It is written to the audit log.</span>
          </div>
          @if (error()) {
            <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
          }
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" (click)="editing.set(null)">Cancel</button>
            <button type="submit" class="btn btn-primary">Save</button>
          </div>
        </form>
      </app-dialog>
    }
  `
})
export class AdminWorkspacesComponent {
  private readonly state = inject(CloudStateService);
  readonly items = signal<AdminWorkspace[]>([]);
  readonly loaded = signal(false);
  readonly failed = signal(false);
  readonly editing = signal<AdminWorkspace | null>(null);
  readonly message = signal<{ tone: 'success' | 'error'; text: string } | null>(null);
  readonly error = signal<string | null>(null);
  quota: number | null = null;
  owner = '';
  readonly bytes = formatBytes;

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.items.set(await this.state.client.listAllWorkspaces());
      this.loaded.set(true);
    } catch (err) {
      this.failed.set(true);
      this.message.set({ tone: 'error', text: this.state.errorText(err) });
    }
  }

  open(w: AdminWorkspace): void {
    this.quota = w.quotaBytes === null ? null : w.quotaBytes / GB;
    this.owner = '';
    this.error.set(null);
    this.editing.set(w);
  }

  async save(w: AdminWorkspace): Promise<void> {
    this.error.set(wrongNumber());
    if (this.error()) return;
    const quotaBytes = this.quota === null ? null : Math.round(this.quota * GB);
    const change: AdminUpdateWorkspace = {
      ...(quotaBytes !== w.quotaBytes ? { quotaBytes } : {}),
      ...(this.owner.trim() ? { owner: this.owner } : {})
    };
    try {
      if (Object.keys(change).length) await this.state.client.updateWorkspace(w.id, change);
      this.editing.set(null);
      this.message.set({ tone: 'success', text: 'Saved.' });
      await this.load();
      void this.state.refreshSpaces().catch(() => undefined);
    } catch (err) {
      this.error.set(this.state.errorText(err));
    }
  }
}

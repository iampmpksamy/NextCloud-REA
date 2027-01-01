import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import type { SpaceRole, Workspace, WorkspaceMember } from '@dainas/shared-types';
import { StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes } from '../../core/format';
import { DialogComponent } from '../files/dialog.component';
import { KIND_NAMES, ROLE_NAMES } from './workspaces.component';

type Asking = { kind: 'invite' | 'rename' | 'leave' | 'delete' } | { kind: 'remove'; member: WorkspaceMember };

@Component({
  selector: 'app-workspace',
  standalone: true,
  imports: [FormsModule, RouterLink, StatusBadgeComponent, DialogComponent],
  template: `
    <div class="page-stack">
      <div aria-live="polite">
        @if (message(); as m) {
          <div class="alert-banner" [attr.data-tone]="m.tone"><span>{{ m.text }}</span></div>
        }
      </div>
      @if (workspace(); as w) {
        <div class="page-header">
          <div>
            <h1>{{ w.name }}</h1>
            <p class="page-subtitle">
              {{ kinds[w.kind] }} workspace. You are {{ w.role === 'owner' ? 'an owner' : 'a ' + w.role }}.
              {{ bytes(w.usedBytes) }}{{ w.quotaBytes === null ? '' : ' of ' + bytes(w.quotaBytes) }} used.
            </p>
          </div>
          <div class="tools">
            <a [routerLink]="state.linkTo(w.id)" class="btn btn-secondary">Files</a>
            @if (w.role !== 'member') {
              <button type="button" class="btn btn-primary" (click)="ask({ kind: 'invite' })">Add person</button>
            }
          </div>
        </div>

        <ul class="surface-card rows" aria-label="People in this workspace">
          @for (m of w.members; track m.userId) {
            <li>
              <div class="text">
                <strong>{{ m.displayName }}{{ m.userId === me() ? ' (you)' : '' }}</strong>
                <small>{{ m.username }}</small>
              </div>
              @if (m.disabled) {
                <dainas-status-badge tone="warning">Disabled</dainas-status-badge>
              }
              @if (w.role === 'owner') {
                <select class="form-input role" [attr.aria-label]="'Role of ' + m.displayName" [ngModel]="m.role" (ngModelChange)="changeRole(m, $event)">
                  @for (r of roleList; track r) {
                    <option [value]="r">{{ roles[r] }}</option>
                  }
                </select>
              } @else {
                <span>{{ roles[m.role] }}</span>
              }
              @if (m.userId !== me() && (w.role === 'owner' || (w.role === 'manager' && m.role === 'member'))) {
                <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Remove ' + m.displayName" (click)="ask({ kind: 'remove', member: m })">Remove</button>
              }
            </li>
          }
        </ul>

        <section class="surface-card">
          <h2>What each role may do</h2>
          <ul class="roles">
            <li><strong>Member:</strong> see, add, change, and move files to the trash.</li>
            <li><strong>Manager:</strong> also add and remove members, delete for good, and take files out of the workspace.</li>
            <li><strong>Owner:</strong> also change roles, rename and delete the workspace.</li>
          </ul>
        </section>

        <div class="tools">
          <button type="button" class="btn btn-secondary" (click)="ask({ kind: 'leave' })">Leave workspace</button>
          @if (w.role === 'owner') {
            <button type="button" class="btn btn-secondary" (click)="ask({ kind: 'rename' })">Rename</button>
            <button type="button" class="btn btn-secondary" (click)="ask({ kind: 'delete' })">Delete workspace</button>
          }
        </div>
      }
    </div>

    @if (asking(); as a) {
      <app-dialog [heading]="headings[a.kind]" (closed)="asking.set(null)">
        <form (ngSubmit)="confirm(a)">
          @switch (a.kind) {
            @case ('invite') {
              <div class="form-field">
                <label for="member-name">Username</label>
                <input id="member-name" name="member-name" class="form-input" autocomplete="off" [(ngModel)]="text" required aria-describedby="member-hint" />
                <span class="field-hint" id="member-hint">Of somebody on this server. They see all files of this workspace.</span>
              </div>
              @if (workspace()?.role === 'owner') {
                <div class="form-field">
                  <label for="member-role">Role</label>
                  <select id="member-role" name="member-role" class="form-input" [(ngModel)]="role">
                    @for (r of roleList; track r) {
                      <option [value]="r">{{ roles[r] }}</option>
                    }
                  </select>
                </div>
              }
            }
            @case ('rename') {
              <div class="form-field">
                <label for="new-name">Name</label>
                <input id="new-name" name="new-name" class="form-input" autocomplete="off" maxlength="100" [(ngModel)]="text" required />
              </div>
            }
            @case ('leave') {
              <p>You will no longer see the files. What you added stays in the workspace.</p>
            }
            @case ('delete') {
              <p>This works only when the workspace has no files and its trash is empty. Its calendars, tasks and contacts are deleted with it, for all members.</p>
            }
            @case ('remove') {
              <p>{{ nameOf(a) }} loses access at once. The files stay in the workspace. Copies on their devices may remain.</p>
            }
          }
          @if (error()) {
            <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
          }
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" (click)="asking.set(null)">Cancel</button>
            <button type="submit" class="btn" [class.btn-primary]="a.kind === 'invite' || a.kind === 'rename'" [class.btn-danger]="a.kind !== 'invite' && a.kind !== 'rename'">
              {{ buttons[a.kind] }}
            </button>
          </div>
        </form>
      </app-dialog>
    }
  `,
  styles: [
    `
      .tools {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
      }
      .role {
        width: auto;
        min-width: 8rem;
      }
      h2 {
        margin: 0 0 0.5rem;
        font-size: 1rem;
      }
      .roles {
        margin: 0;
        padding-left: 1.1rem;
        color: var(--dainas-text-secondary);
        line-height: 1.7;
      }
    `
  ]
})
export class WorkspaceComponent {
  readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  /** From the address. */
  readonly id = input.required<string>();

  readonly workspace = signal<Workspace | null>(null);
  readonly me = computed(() => this.state.user()?.id);
  readonly message = signal<{ tone: 'success' | 'error'; text: string } | null>(null);
  readonly asking = signal<Asking | null>(null);
  readonly error = signal<string | null>(null);
  text = '';
  role: SpaceRole = 'member';

  readonly roles = ROLE_NAMES;
  readonly kinds = KIND_NAMES;
  readonly roleList: SpaceRole[] = ['member', 'manager', 'owner'];
  readonly headings = { invite: 'Add person', rename: 'Rename workspace', leave: 'Leave this workspace?', delete: 'Delete this workspace?', remove: 'Remove this person?' };
  readonly buttons = { invite: 'Add', rename: 'Rename', leave: 'Leave', delete: 'Delete workspace', remove: 'Remove' };
  readonly bytes = formatBytes;

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
  }

  private async load(): Promise<void> {
    try {
      this.workspace.set(await this.state.client.getWorkspace(this.id()));
    } catch (err) {
      this.workspace.set(null);
      this.message.set({ tone: 'error', text: this.state.errorText(err) });
    }
  }

  nameOf(asking: Asking): string {
    return asking.kind === 'remove' ? asking.member.displayName : '';
  }

  ask(asking: Asking): void {
    this.text = asking.kind === 'rename' ? (this.workspace()?.name ?? '') : '';
    this.role = 'member';
    this.error.set(null);
    this.message.set(null);
    this.asking.set(asking);
  }

  async confirm(a: Asking): Promise<void> {
    const client = this.state.client;
    const id = this.id();
    try {
      if (a.kind === 'invite') {
        this.workspace.set(await client.addMember(id, { username: this.text, role: this.role }));
        this.message.set({ tone: 'success', text: `${this.text} is in the workspace now.` });
      } else if (a.kind === 'rename') {
        this.workspace.set(await client.renameWorkspace(id, this.text));
      } else if (a.kind === 'remove') {
        await client.removeMember(id, a.member.userId);
        await this.load();
        this.message.set({ tone: 'success', text: `${a.member.displayName} has no access any more.` });
      } else {
        if (a.kind === 'leave') await client.removeMember(id, this.me()!);
        else await client.deleteWorkspace(id);
        if (this.state.workspaceId() === id) this.state.workspaceId.set(null);
        await this.router.navigateByUrl('/settings/workspaces');
      }
      this.asking.set(null);
      await this.state.refreshSpaces();
    } catch (err) {
      this.error.set(this.state.errorText(err));
    }
  }

  async changeRole(member: WorkspaceMember, role: SpaceRole): Promise<void> {
    try {
      this.workspace.set(await this.state.client.changeMember(this.id(), member.userId, role));
      this.message.set({ tone: 'success', text: `${member.displayName} is ${ROLE_NAMES[role].toLowerCase()} now.` });
      await this.state.refreshSpaces();
    } catch (err) {
      this.message.set({ tone: 'error', text: this.state.errorText(err) });
      // Shows the old role again
      this.workspace.set(null);
      await this.load();
    }
  }
}

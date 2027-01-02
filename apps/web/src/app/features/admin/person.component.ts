import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { CloudApiError } from '@dainas/cloud-sdk';
import type { AdminUser, UpdateUser, UserRole } from '@dainas/shared-types';
import { StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes, formatWhen } from '../../core/format';
import { wrongNumber } from '../../core/number-fields';
import { DialogComponent } from '../files/dialog.component';

const GB = 1000 ** 3;
type Dialog = 'password' | 'factor' | 'disable' | 'remove';

@Component({
  selector: 'app-person',
  standalone: true,
  imports: [FormsModule, RouterLink, StatusBadgeComponent, DialogComponent],
  template: `
    <div class="page-stack">
      <a routerLink="/admin/people">Back to People</a>
      <div aria-live="polite">
        @if (message(); as m) {
          <div class="alert-banner" [attr.data-tone]="m.tone"><span>{{ m.text }}</span></div>
        }
      </div>
      @if (person(); as p) {
        <div class="page-header">
          <div>
            <h1>{{ p.displayName }}</h1>
            <p class="page-subtitle">{{ p.username }}{{ p.email ? ' · ' + p.email : '' }}</p>
          </div>
          @if (p.disabled) {
            <dainas-status-badge tone="warning">Disabled</dainas-status-badge>
          }
        </div>
        <form class="surface-card stack narrow" (ngSubmit)="save()">
          <h2>Access</h2>
          <div class="form-field">
            <label for="person-name">Name</label>
            <input id="person-name" name="person-name" type="text" class="form-input" autocomplete="off" maxlength="100" [(ngModel)]="displayName" required />
          </div>
          <div class="form-field">
            <label for="person-role">Role on this server</label>
            <select id="person-role" name="role" class="form-input" [(ngModel)]="role" aria-describedby="person-role-hint">
              <option value="member">Member</option>
              <option value="admin">Administrator</option>
            </select>
            <span class="field-hint" id="person-role-hint">Administrators manage people and the server. They see no files of others, but they can make somebody an owner of a workspace. That is logged, and its owners are told.</span>
          </div>
          <div class="form-field">
            <label for="person-quota">Storage limit in GB</label>
            <input id="person-quota" name="quota" type="number" min="0" step="any" class="form-input" [(ngModel)]="quota" aria-describedby="person-quota-hint" />
            <span class="field-hint" id="person-quota-hint">{{ bytes(p.usedBytes) }} used. Uploads stop at the limit. Empty means no limit.</span>
          </div>
          <div><button type="submit" class="btn btn-primary" [disabled]="busy()">Save</button></div>
        </form>
        <dl class="kv-list surface-card narrow">
          <div class="kv-item"><dt>Workspaces</dt><dd>{{ p.workspaces.join(', ') || 'None' }}</dd></div>
          <div class="kv-item"><dt>Second factor</dt><dd>{{ p.secondFactor ? 'On' : 'Off' }}</dd></div>
          <div class="kv-item"><dt>Last active</dt><dd>{{ p.lastSeenAt ? when(p.lastSeenAt) : 'Not signed in' }}</dd></div>
          <div class="kv-item"><dt>Added</dt><dd>{{ when(p.createdAt) }}</dd></div>
        </dl>
        @if (own()) {
          <p class="page-subtitle">This is your own account. Password and second factor are in Settings.</p>
        } @else {
          <section class="surface-card stack narrow">
            <h2>Help or remove</h2>
            <p class="page-subtitle">Whoever sets a new password could sign in as that person. So it is written to the audit log, and the person gets a mail if there is an address.</p>
            <div class="buttons">
              <button type="button" class="btn btn-secondary" (click)="ask('password')">Set a new password</button>
              @if (p.secondFactor) {
                <button type="button" class="btn btn-secondary" (click)="ask('factor')">Turn off second factor</button>
              }
              @if (p.disabled) {
                <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="setDisabled(false)">Enable</button>
              } @else {
                <button type="button" class="btn btn-secondary" (click)="ask('disable')">Disable</button>
              }
              <button type="button" class="btn btn-danger" (click)="ask('remove')">Remove</button>
            </div>
          </section>
        }
      }
    </div>

    @if (dialog(); as d) {
      @let p = person()!;
      <app-dialog [heading]="headings[d]" (closed)="dialog.set(null)">
        <form (ngSubmit)="act(d)">
          @switch (d) {
            @case ('password') {
              <p>{{ p.displayName }} is signed out everywhere, and replaces this password when signing in. Passkeys and the mail address are removed, in case a stranger added them. The second factor stays.</p>
              <div class="form-field">
                <label for="given-password">New password</label>
                <input id="given-password" name="given-password" type="password" class="form-input" autocomplete="new-password" minlength="10" [(ngModel)]="password" required aria-describedby="given-password-hint" />
                <span class="field-hint" id="given-password-hint">At least 10 characters.</span>
              </div>
            }
            @case ('factor') {
              <p>For a lost phone. Be sure that it is really {{ p.displayName }} who asks. Afterwards the password alone opens the account. Passkeys are removed, and {{ p.displayName }} is signed out everywhere.</p>
            }
            @case ('disable') {
              <p>{{ p.displayName }} is signed out everywhere and cannot sign in. The files stay.</p>
            }
            @case ('remove') {
              <p>The account ends at once. Files in workspaces stay there. What happens to the {{ bytes(p.usedBytes) }} of personal files?</p>
              <label class="check"><input type="radio" name="files" value="give" [(ngModel)]="files" /> Give them to somebody</label>
              @if (files === 'give') {
                <div class="form-field">
                  <label for="receiver">Who receives them</label>
                  <select id="receiver" name="receiver" class="form-input" [(ngModel)]="receiver" required aria-describedby="receiver-hint">
                    @for (u of receivers(); track u.id) {
                      <option [value]="u.username">{{ u.displayName }} ({{ u.username }})</option>
                    }
                  </select>
                  <span class="field-hint" id="receiver-hint">They become the workspace "Files of {{ p.displayName }}", with older versions and trash. That person can read all of it. Calendars, tasks and contacts are not given to anybody: they are deleted.</span>
                </div>
                <div class="form-field">
                  <label for="given-quota">Storage limit of this workspace in GB</label>
                  <input id="given-quota" name="given-quota" type="number" min="0" step="any" class="form-input" [(ngModel)]="givenQuota" aria-describedby="given-quota-hint" />
                  <span class="field-hint" id="given-quota-hint">Empty means no limit.</span>
                </div>
              }
              <label class="check"><input type="radio" name="files" value="delete" [(ngModel)]="files" /> Delete them for good, with calendars and contacts</label>
              @if (files === 'delete') {
                <div class="form-field">
                  <label for="remove-confirm">Type {{ p.username }} to confirm</label>
                  <input id="remove-confirm" name="remove-confirm" type="text" class="form-input" autocomplete="off" [(ngModel)]="typed" required />
                </div>
              }
            }
          }
          @if (error()) {
            <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
          }
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="dialog.set(null)">Cancel</button>
            <button type="submit" class="btn" [class.btn-primary]="d === 'password'" [class.btn-danger]="d !== 'password'" [disabled]="busy() || (d === 'remove' && files === 'give' && !receiver)">{{ actions[d] }}</button>
          </div>
        </form>
      </app-dialog>
    }
  `,
  styles: ['.buttons { display: flex; flex-wrap: wrap; gap: 0.6rem; }']
})
export class PersonComponent {
  private readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly id = inject(ActivatedRoute).snapshot.paramMap.get('id')!;
  readonly users = signal<AdminUser[]>([]);
  readonly person = computed(() => this.users().find((u) => u.id === this.id) ?? null);
  readonly own = computed(() => this.state.user()?.id === this.id);
  readonly receivers = computed(() => this.users().filter((u) => u.id !== this.id && !u.disabled));
  readonly message = signal<{ tone: 'success' | 'error'; text: string } | null>(null);
  readonly dialog = signal<Dialog | null>(null);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly headings: Record<Dialog, string> = {
    password: 'Set a new password',
    factor: 'Turn off the second factor?',
    disable: 'Disable this account?',
    remove: 'Remove this person?'
  };
  readonly actions: Record<Dialog, string> = { password: 'Set password', factor: 'Turn it off', disable: 'Disable', remove: 'Remove person' };
  readonly bytes = formatBytes;
  readonly when = formatWhen;
  displayName = '';
  role: UserRole = 'member';
  quota: number | null = null;
  password = '';
  files: 'give' | 'delete' = 'give';
  receiver = '';
  givenQuota: number | null = null;
  private answerLost = false;
  typed = '';

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.users.set(await this.state.client.listUsers());
      const p = this.person();
      if (!p) return this.message.set({ tone: 'error', text: 'This person does not exist.' });
      this.displayName = p.displayName;
      this.role = p.role;
      this.quota = p.quotaBytes === null ? null : p.quotaBytes / GB;
    } catch (err) {
      this.message.set({ tone: 'error', text: this.state.errorText(err) });
    }
  }

  ask(dialog: Dialog): void {
    this.password = this.receiver = this.typed = '';
    this.files = 'give';
    this.givenQuota = this.quota;
    this.answerLost = false;
    this.error.set(null);
    this.dialog.set(dialog);
  }

  async save(): Promise<void> {
    const wrong = wrongNumber();
    if (wrong) return this.message.set({ tone: 'error', text: wrong });
    const p = this.person()!;
    const quotaBytes = this.quota === null ? null : Math.round(this.quota * GB);
    // Only what changed, so the audit log says what really happened
    const change: UpdateUser = {};
    if (this.displayName !== p.displayName) change.displayName = this.displayName;
    if (this.role !== p.role) change.role = this.role;
    if (quotaBytes !== p.quotaBytes) change.quotaBytes = quotaBytes;
    return this.run(async () => {
      if (Object.keys(change).length) await this.state.client.updateUser(p.id, change);
      return 'Saved.';
    });
  }

  setDisabled(disabled: boolean): Promise<void> {
    return this.run(async () => {
      await this.state.client.updateUser(this.id, { disabled });
      return disabled ? 'The account is disabled.' : 'The account is enabled.';
    });
  }

  async act(dialog: Dialog): Promise<void> {
    const wrong = wrongNumber();
    if (wrong) return this.error.set(wrong);
    const client = this.state.client;
    const name = this.person()!.displayName;
    switch (dialog) {
      case 'disable':
        return this.setDisabled(true);
      case 'password':
        return this.run(async () => {
          await client.recoverUser(this.id, { password: this.password });
          return `Tell ${name} the new password. It has to be replaced when signing in.`;
        });
      case 'factor':
        return this.run(async () => {
          await client.recoverUser(this.id, { secondFactor: 'off' });
          return 'The second factor is off.';
        });
      case 'remove':
        return this.run(async () => {
          const quotaBytes = this.givenQuota === null ? null : Math.round(this.givenQuota * GB);
          await client
            .removeUser(this.id, this.files === 'give' ? { files: 'give', to: this.receiver, quotaBytes } : { files: 'delete', confirm: this.typed })
            .catch((err: unknown) => {
              // The first try worked, only its answer did not arrive
              if (this.answerLost && err instanceof CloudApiError && err.statusCode === 404) return;
              this.answerLost ||= !(err instanceof CloudApiError) || err.statusCode >= 500;
              throw err;
            });
          await this.state.refreshSpaces().catch(() => undefined);
          await this.router.navigateByUrl('/admin/people', { state: { removed: `${name} is removed.` } });
          return null;
        });
    }
  }

  private async run(action: () => Promise<string | null>): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    this.message.set(null);
    try {
      const text = await action();
      this.dialog.set(null);
      if (text === null) return;
      await this.load();
      if (!this.message()) this.message.set({ tone: 'success', text });
    } catch (err) {
      if (this.dialog()) this.error.set(this.state.errorText(err));
      else this.message.set({ tone: 'error', text: this.state.errorText(err) });
    } finally {
      this.password = '';
      this.busy.set(false);
    }
  }
}

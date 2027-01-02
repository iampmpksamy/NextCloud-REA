import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-account-settings',
  standalone: true,
  imports: [FormsModule, RouterLink],
  template: `
    <div class="page-stack narrow">
      <h1>Account</h1>
      @if (state.user(); as u) {
        <dl class="kv-list surface-card">
          <div class="kv-item"><dt>Username</dt><dd>{{ u.username }}</dd></div>
          <div class="kv-item"><dt>Mail address</dt><dd>{{ email() }} <a routerLink="/settings/account/mail">Change</a></dd></div>
          <div class="kv-item"><dt>Role</dt><dd>{{ u.role === 'admin' ? 'Administrator' : 'Member' }}</dd></div>
        </dl>
      }
      <form class="surface-card stack" (ngSubmit)="rename()">
        <div class="form-field">
          <label for="display-name">Name</label>
          <input id="display-name" name="display-name" type="text" class="form-input" autocomplete="name" maxlength="100" [(ngModel)]="displayName" required aria-describedby="display-name-hint" />
          <span class="field-hint" id="display-name-hint">People in your workspaces see it.</span>
        </div>
        <div aria-live="polite">
          @if (renamed(); as text) {
            <p class="page-subtitle">{{ text }}</p>
          }
        </div>
        <div><button type="submit" class="btn btn-secondary">Save name</button></div>
      </form>
      <form class="surface-card stack" (ngSubmit)="change()">
        <h2>Change password</h2>
        <p class="page-subtitle">Every other browser and device is signed out.</p>
          <div class="form-field">
            <label for="current-password">Current password</label>
            <input id="current-password" name="current-password" type="password" class="form-input" autocomplete="current-password" [(ngModel)]="current" required />
          </div>
          <div class="form-field">
            <label for="new-password">New password</label>
            <input id="new-password" name="new-password" type="password" class="form-input" autocomplete="new-password" [(ngModel)]="next" required aria-describedby="new-password-hint" minlength="10" />
            <span class="field-hint" id="new-password-hint">At least 10 characters.</span>
          </div>
          <label class="check"><input type="checkbox" name="remove-passkeys" [(ngModel)]="removePasskeys" /> Also remove my passkeys, in case a stranger added one</label>
          <label class="check"><input type="checkbox" name="remove-app-passwords" [(ngModel)]="removeAppPasswords" /> Also remove my app passwords. Other apps have to be set up again</label>
          @if (hasEmail()) {
            <label class="check"><input type="checkbox" name="remove-email" [(ngModel)]="removeEmail" /> Also remove the mail address {{ email() }}, if it is not yours</label>
          }
        @if (error()) {
          <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
        }
        @if (done()) {
          <div class="alert-banner" data-tone="success" role="status"><span>Your password is changed.</span></div>
        }
        <div><button type="submit" class="btn btn-primary" [disabled]="busy()">Change password</button></div>
      </form>
    </div>
  `
})
export class AccountSettingsComponent {
  readonly state = inject(CloudStateService);
  displayName = this.state.user()?.displayName ?? '';
  readonly renamed = signal<string | null>(null);
  current = '';
  next = '';
  removePasskeys = false;
  removeAppPasswords = false;
  removeEmail = false;
  readonly email = signal('');
  readonly hasEmail = signal(false);
  readonly busy = signal(false);
  readonly done = signal(false);
  readonly error = signal<string | null>(null);

  constructor() {
    void this.loadEmail();
  }

  private async loadEmail(): Promise<void> {
    const security = await this.state.client.getSecurity().catch(() => null);
    this.email.set(security ? (security.email ?? 'None') : 'This could not be loaded. Load the page again.');
    this.hasEmail.set(Boolean(security?.email));
  }

  async rename(): Promise<void> {
    try {
      this.state.user.set(await this.state.client.renameAccount(this.displayName));
      this.renamed.set('Your name is saved.');
    } catch (err) {
      this.renamed.set(this.state.errorText(err));
    }
  }

  async change(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    this.done.set(false);
    try {
      await this.state.client.changePassword({ current: this.current, next: this.next, removePasskeys: this.removePasskeys, removeAppPasswords: this.removeAppPasswords, removeEmail: this.removeEmail });
      this.done.set(true);
      this.removePasskeys = false;
      this.removeAppPasswords = false;
      this.removeEmail = false;
      await this.loadEmail();
      this.next = '';
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.current = '';
      this.busy.set(false);
    }
  }
}

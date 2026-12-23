import { Component, type OnInit, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { SessionStatus } from '@dainas/shared-types';
import { CloudApiError } from '@dainas/cloud-sdk';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { answerWithPasskey } from '../../core/passkeys';

/** Name and password, then a code if the account needs one. Or a passkey instead of both. */
@Component({
  selector: 'app-credentials',
  standalone: true,
  imports: [FormsModule, DainasIconComponent],
  template: `
    @if (firstPassword()) {
      <form (ngSubmit)="sendOwnPassword()">
        <p>Your password came from an administrator. Choose your own, so that only you know it.</p>
        <div class="form-field">
          <label for="own-password">New password</label>
          <input id="own-password" name="own-password" type="password" class="form-input" autocomplete="new-password" minlength="10" [(ngModel)]="password" required aria-describedby="own-password-hint" />
          <span class="field-hint" id="own-password-hint">At least 10 characters.</span>
        </div>
        @if (error()) {
          <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
        }
        <button type="submit" class="btn btn-primary" [disabled]="busy()">Save and continue</button>
      </form>
      <button type="button" class="btn btn-secondary" (click)="back()">Back</button>
    } @else if (ticket()) {
      <form (ngSubmit)="sendCode()">
        <p>{{ recovery() ? 'Enter one of the recovery codes that you saved.' : 'Enter the six digits that your authenticator app shows for 6DAiNAS Cloud.' }}</p>
        <div class="form-field">
          <label for="second-code">{{ recovery() ? 'Recovery code' : 'Code' }}</label>
          <input id="second-code" name="second-code" type="text" class="form-input" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" [attr.inputmode]="recovery() ? 'text' : 'numeric'" [(ngModel)]="code" required />
        </div>
        @if (error()) {
          <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
        }
        <button type="submit" class="btn btn-primary" [disabled]="busy()">Continue</button>
      </form>
      <button type="button" class="btn btn-secondary" (click)="recovery.set(!recovery()); code = ''; error.set(null)">{{ recovery() ? 'Use the authenticator app' : 'Use a recovery code' }}</button>
      <p class="page-subtitle">Lost both? An administrator can turn the second factor off for you. If you are the only one, use the reset command on the server machine.</p>
      <button type="button" class="btn btn-secondary" (click)="back()">Back</button>
    } @else {
      <form (ngSubmit)="sendPassword()">
        @if (!person()) {
          <div class="form-field">
            <label for="username">Username</label>
            <input id="username" name="username" type="text" class="form-input" autocomplete="username" [(ngModel)]="username" required />
          </div>
        }
        <div class="form-field">
          <label for="password">Password</label>
          <input id="password" name="password" type="password" class="form-input" autocomplete="current-password" [(ngModel)]="password" required />
        </div>
        @if (error()) {
          <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
        }
        <button type="submit" class="btn btn-primary" [disabled]="busy()">{{ busy() ? 'Signing in…' : person() ? 'Sign in again' : 'Sign in' }}</button>
      </form>
      @if (passkeys()) {
        <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="usePasskey()"><dainas-icon name="key" /> Use a passkey</button>
      }
    }
  `,
  styles: [':host, form { display: flex; flex-direction: column; gap: 0.9rem; } p { margin: 0; }']
})
export class CredentialsComponent implements OnInit {
  private readonly state = inject(CloudStateService);
  /** Set when this person has to sign in again. */
  readonly person = input<string | null>(null);
  readonly signedIn = output<SessionStatus>();
  readonly step = output<'password' | 'code' | 'own-password'>();
  readonly firstPassword = signal<string | null>(null);
  /** Typed already, for example when an account of this browser has to sign in again. */
  readonly suggested = input('');
  readonly ticket = signal<string | null>(null);
  readonly recovery = signal(false);
  readonly passkeys = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  username = '';
  password = '';
  code = '';

  constructor() {
    void this.state.client.getSignInOptions().then((o) => this.passkeys.set(o.passkeys && 'PublicKeyCredential' in window), () => undefined);
  }

  sendPassword(): Promise<void> {
    return this.run(async () => {
      const status = await this.state.client.login({ username: this.person() ?? this.username, password: this.password });
      if (!status.secondFactor) return this.next(status);
      this.code = '';
      this.recovery.set(false);
      this.ticket.set(status.secondFactor.ticket);
      this.step.emit('code');
    });
  }

  sendCode(): Promise<void> {
    return this.run(async () => this.next(await this.state.client.sendSecondFactor({ ticket: this.ticket()!, code: this.code })));
  }

  private next(status: SessionStatus): void {
    if (!status.firstPassword) return this.signedIn.emit(status);
    this.firstPassword.set(status.firstPassword.ticket);
    this.step.emit('own-password');
  }

  sendOwnPassword(): Promise<void> {
    return this.run(async () =>
      this.signedIn.emit(await this.state.client.sendFirstPassword({ token: this.firstPassword()!, password: this.password }))
    );
  }

  usePasskey(): Promise<void> {
    return this.run(async () => this.signedIn.emit(await this.state.client.signInWithPasskey(await answerWithPasskey(this.state.client))));
  }

  ngOnInit(): void {
    this.username = this.suggested();
  }

  back(): void {
    this.ticket.set(null);
    this.firstPassword.set(null);
    this.error.set(null);
    this.step.emit('password');
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await action();
    } catch (err) {
      if (err instanceof CloudApiError && err.code === 'SIGN_IN_AGAIN') this.back();
      this.error.set(this.state.errorText(err));
    } finally {
      this.password = '';
      this.code = '';
      this.busy.set(false);
    }
  }
}

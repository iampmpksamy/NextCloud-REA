import { Location } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-new-password',
  standalone: true,
  imports: [FormsModule, RouterLink],
  template: `
    <div class="start">
      <h1>New password</h1>
      @if (done()) {
        <div class="alert-banner" data-tone="success" role="status">
          <span>Your password is changed. Every browser and device was signed out, and passkeys were removed.</span>
        </div>
        <a routerLink="/sign-in" class="btn btn-primary">Sign in</a>
      } @else if (!token) {
        <div class="alert-banner" data-tone="error" role="alert"><span>This link is not complete. Open it again from the message.</span></div>
        <a routerLink="/sign-in/forgotten">Ask for a new link</a>
      } @else {
        <form class="surface-card stack" (ngSubmit)="save()">
          <div class="form-field">
            <label for="reset-password">New password</label>
            <input id="reset-password" name="reset-password" type="password" class="form-input" autocomplete="new-password" minlength="10" [(ngModel)]="password" required aria-describedby="reset-password-hint" />
            <span class="field-hint" id="reset-password-hint">At least 10 characters.</span>
          </div>
          @if (error()) {
            <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
          }
          <button type="submit" class="btn btn-primary" [disabled]="busy()">Save</button>
        </form>
        <a routerLink="/sign-in/forgotten">Ask for a new link</a>
      }
    </div>
  `
})
export class NewPasswordComponent {
  private readonly state = inject(CloudStateService);
  readonly token = inject(ActivatedRoute).snapshot.fragment;
  readonly done = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  password = '';

  constructor() {
    // Out of the address bar and the history, where others could find it
    inject(Location).replaceState('/sign-in/new-password');
  }

  async save(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.state.client.completePasswordReset({ token: this.token!, password: this.password });
      this.done.set(true);
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.password = '';
      this.busy.set(false);
    }
  }
}

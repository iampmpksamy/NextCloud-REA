import { Component, ElementRef, effect, inject, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import type { SessionStatus } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';
import { CredentialsComponent } from './credentials.component';

/** Lies over the page that was open, so signing in again continues in the same place. */
@Component({
  selector: 'app-session-ended',
  standalone: true,
  imports: [CredentialsComponent],
  template: `
    <dialog #box class="dialog" aria-labelledby="session-ended-title" (close)="state.sessionEnded.set(false)">
      @if (state.sessionEnded()) {
        <h2 id="session-ended-title">Your session ended</h2>
        <p>Sign in as <strong>{{ state.user()?.username }}</strong> to continue on this page.</p>
        <app-credentials [person]="state.user()?.username ?? ''" (signedIn)="enter($event)" />
        @if (error()) {
          <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
        }
        <div class="dialog-actions">
          <button type="button" class="btn btn-secondary" (click)="leave()">Sign out</button>
        </div>
      }
    </dialog>
  `
})
export class SessionEndedComponent {
  readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  readonly error = signal<string | null>(null);
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');

  constructor() {
    effect(() => {
      const dialog = this.box().nativeElement;
      if (this.state.sessionEnded() && !dialog.open) dialog.showModal();
      if (!this.state.sessionEnded() && dialog.open) dialog.close();
    });
  }

  async enter(status: SessionStatus): Promise<void> {
    this.state.apply(status);
    // Leave and return, so that the page asks for its data again
    const here = this.router.url;
    await this.router.navigateByUrl('/settings/release', { skipLocationChange: true });
    await this.router.navigateByUrl(here);
  }

  async leave(): Promise<void> {
    this.error.set(null);
    try {
      await this.state.logout();
    } catch (err) {
      return this.error.set(this.state.errorText(err)); // Still signed in, as far as we know
    }
    await this.router.navigateByUrl('/sign-in');
  }
}

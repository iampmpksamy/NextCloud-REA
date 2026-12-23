import { Component, type OnDestroy, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type { SessionStatus } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';
import { TransfersService } from '../../core/transfers.service';
import { CredentialsComponent } from './credentials.component';

/** Signs in, or adds another account to those that are signed in here. */
@Component({
  selector: 'app-sign-in',
  standalone: true,
  imports: [CredentialsComponent, RouterLink],
  template: `
    <div class="start">
      <h1>{{ heading() }}</h1>
      @if (adding && step() === 'password') {
        <p class="page-subtitle">{{ state.user()?.displayName }} stays signed in. You switch in the account menu.</p>
      }
      @if (adding && transfers.busy()) {
        <div class="alert-banner" data-tone="warning" role="status"><span>Wait until your uploads are finished, or cancel them.</span></div>
      } @else {
      <app-credentials class="surface-card" (step)="step.set($event)" (signedIn)="enter($event)" />
      }
      @if (step() === 'password') {
        @if (adding) {
          <a routerLink="/home">Cancel</a>
        } @else {
          <a routerLink="/sign-in/forgotten">Forgotten your password?</a>
        }
      }
    </div>
  `
})
export class SignInComponent implements OnDestroy {
  readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  readonly adding = this.route.snapshot.data['adding'] === true;
  readonly transfers = inject(TransfersService);
  readonly step = signal<'password' | 'code' | 'own-password'>('password');
  readonly heading = computed(
    () => ({ password: this.adding ? 'Add account' : 'Sign in', code: 'Second factor', 'own-password': 'Choose your password' })[this.step()]
  );

  constructor() {
    this.state.client.addingAccount = this.adding;
  }

  ngOnDestroy(): void {
    this.state.client.addingAccount = false;
  }

  async enter(status: SessionStatus): Promise<void> {
    if (this.adding) return location.assign('/home'); // Nothing of the other account may stay on the page
    this.state.apply(status);
    // The router accepts only addresses of this app, so "next" cannot lead to another site.
    const next = this.route.snapshot.queryParamMap.get('next');
    await this.router.navigateByUrl(next?.startsWith('/') && !next.startsWith('//') ? next : '/home');
  }
}

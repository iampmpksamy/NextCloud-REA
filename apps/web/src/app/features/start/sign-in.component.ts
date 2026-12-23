import { Component, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type { SessionStatus } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';
import { CredentialsComponent } from './credentials.component';

@Component({
  selector: 'app-sign-in',
  standalone: true,
  imports: [CredentialsComponent, RouterLink],
  template: `
    <div class="start">
      <h1>{{ step() === 'code' ? 'Second factor' : 'Sign in' }}</h1>
      <app-credentials class="surface-card" (step)="step.set($event)" (signedIn)="enter($event)" />
      @if (step() === 'password') {
        <a routerLink="/sign-in/forgotten">Forgotten your password?</a>
      }
    </div>
  `
})
export class SignInComponent {
  private readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  readonly step = signal<'password' | 'code'>('password');

  async enter(status: SessionStatus): Promise<void> {
    this.state.apply(status);
    // The router accepts only addresses of this app, so "next" cannot lead to another site.
    const next = this.route.snapshot.queryParamMap.get('next');
    await this.router.navigateByUrl(next?.startsWith('/') && !next.startsWith('//') ? next : '/home');
  }
}

import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-sign-in',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="start">
      <h1>Sign in</h1>
      <form class="surface-card" (ngSubmit)="submit()">
          <div class="form-field">
            <label for="username">Username</label>
            <input id="username" name="username" type="text" class="form-input" autocomplete="username" [(ngModel)]="username" required />
          </div>
          <div class="form-field">
            <label for="password">Password</label>
            <input id="password" name="password" type="password" class="form-input" autocomplete="current-password" [(ngModel)]="password" required />
          </div>
        @if (error()) {
          <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
        }
        <button type="submit" class="btn btn-primary" [disabled]="busy()">{{ busy() ? 'Signing in…' : 'Sign in' }}</button>
      </form>
      <p class="intro">Forgotten your password? An administrator of this server can set a new one.</p>
    </div>
  `,
  styles: [`
      .start {
        max-width: 440px;
        margin: 2rem auto;
        display: flex;
        flex-direction: column;
        gap: 1.1rem;
      }
      h1 {
        margin: 0;
        font-size: 1.6rem;
      }
      form {
        display: flex;
        flex-direction: column;
        gap: 0.9rem;
      }
      .intro {
        margin: 0;
        color: var(--dainas-text-secondary);
      }
    `]
})
export class SignInComponent {
  private readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  username = '';
  password = '';
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  async submit(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      this.state.apply(await this.state.client.login({ username: this.username, password: this.password }));
      // The router accepts only addresses of this app, so "next" cannot lead to another site.
      const next = this.route.snapshot.queryParamMap.get('next');
      await this.router.navigateByUrl(next?.startsWith('/') && !next.startsWith('//') ? next : '/home');
    } catch (err) {
      this.error.set(this.state.errorText(err));
      this.password = '';
    } finally {
      this.busy.set(false);
    }
  }
}

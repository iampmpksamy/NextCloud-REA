import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-setup',
  standalone: true,
  imports: [RouterLink, FormsModule],
  template: `
    <div class="start">
      <h1>Set up your server</h1>
      <p class="intro">
        You are creating the first administrator. The setup code shows that this server is yours: it is in the
        server's log and stops working afterwards.
      </p>
      <form class="surface-card" (ngSubmit)="submit()">
          <div class="form-field">
            <label for="setup-code">Setup code</label>
            <input id="setup-code" name="setup-code" type="text" class="form-input" autocomplete="off" [(ngModel)]="code" required aria-describedby="setup-code-hint" />
            <span class="field-hint" id="setup-code-hint">Find it with: docker compose logs api</span>
          </div>
          <div class="form-field">
            <label for="setup-name">Your name</label>
            <input id="setup-name" name="setup-name" type="text" class="form-input" autocomplete="name" [(ngModel)]="displayName" required />
          </div>
          <div class="form-field">
            <label for="setup-username">Username</label>
            <input id="setup-username" name="setup-username" type="text" class="form-input" autocomplete="username" [(ngModel)]="username" required aria-describedby="setup-username-hint" />
            <span class="field-hint" id="setup-username-hint">For signing in. Letters, digits, dots and dashes.</span>
          </div>
          <div class="form-field">
            <label for="setup-password">Password</label>
            <input id="setup-password" name="setup-password" type="password" class="form-input" autocomplete="new-password" [(ngModel)]="password" required aria-describedby="setup-password-hint" minlength="10" />
            <span class="field-hint" id="setup-password-hint">At least 10 characters.</span>
          </div>
        @if (error()) {
          <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
        }
        <button type="submit" class="btn btn-primary" [disabled]="busy()">{{ busy() ? 'Setting up…' : 'Finish setup' }}</button>
      </form>
      <a routerLink="/setup/restore">Restore from a backup instead</a>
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
export class SetupComponent {
  private readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  code = '';
  displayName = '';
  username = '';
  password = '';
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  async submit(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      this.state.apply(
        await this.state.client.setup({
          code: this.code,
          displayName: this.displayName,
          username: this.username,
          password: this.password
        })
      );
      await this.router.navigateByUrl('/admin/setup');
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}

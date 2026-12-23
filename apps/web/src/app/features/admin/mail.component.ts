import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { MailSettings } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-mail',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="page-stack wide-form">
      <div>
        <h1>Outgoing mail</h1>
        <p class="page-subtitle">For password links and notices. Without it, administrators set new passwords.</p>
      </div>
      <div aria-live="polite">
        @if (message(); as m) {
          <div class="alert-banner" [attr.data-tone]="m.tone"><span>{{ m.text }}</span></div>
        }
      </div>
      @if (loaded()) {
        <form class="surface-card stack" (ngSubmit)="save()">
          <div class="fields">
            <div class="form-field grow">
              <label for="mail-host">Mail server</label>
              <input id="mail-host" name="mail-host" type="text" class="form-input" placeholder="smtp.example.com" autocomplete="off" [(ngModel)]="host" required />
            </div>
            <div class="form-field">
              <label for="mail-encryption">Encryption</label>
              <select id="mail-encryption" name="mail-encryption" class="form-input" [(ngModel)]="encryption" (ngModelChange)="port = $event === 'tls' ? 465 : 587">
                <option value="tls">TLS</option>
                <option value="starttls">STARTTLS</option>
              </select>
            </div>
            <div class="form-field">
              <label for="mail-port">Port</label>
              <input id="mail-port" name="mail-port" type="number" min="1" max="65535" class="form-input" [(ngModel)]="port" required />
            </div>
          </div>
          <div class="fields">
            <div class="form-field grow">
              <label for="mail-username">Username</label>
              <input id="mail-username" name="mail-username" type="text" class="form-input" autocomplete="off" [(ngModel)]="username" aria-describedby="mail-username-hint" />
              <span class="field-hint" id="mail-username-hint">Empty if the server needs no sign-in.</span>
            </div>
            <div class="form-field grow">
              <label for="mail-password">Password</label>
              <input id="mail-password" name="mail-password" type="password" class="form-input" autocomplete="new-password" [(ngModel)]="password" aria-describedby="mail-password-hint" />
              <span class="field-hint" id="mail-password-hint">{{ settings()?.hasPassword ? 'Empty keeps the stored one. ' : '' }}Stored encrypted, never shown again.</span>
            </div>
          </div>
          <div class="form-field">
            <label for="mail-sender">Sender address</label>
            <input id="mail-sender" name="mail-sender" type="email" class="form-input" autocomplete="off" [(ngModel)]="sender" required />
          </div>
          <div><button type="submit" class="btn btn-primary" [disabled]="busy()">Save</button></div>
        </form>
        @if (settings(); as s) {
          <section class="surface-card stack">
            <h2>Test</h2>
            @if (s.verified) {
              <div class="alert-banner" data-tone="success"><span>A test message arrived. Mail is ready.</span></div>
            } @else {
              <p>Mail is used only after a test message arrived.</p>
            }
            <form class="fields" (ngSubmit)="test()">
              <div class="form-field grow">
                <label for="mail-to">Send a test to</label>
                <input id="mail-to" name="mail-to" type="email" class="form-input" autocomplete="email" [(ngModel)]="to" required />
              </div>
              <button type="submit" class="btn btn-secondary" [disabled]="busy()">Send a test</button>
            </form>
            @if (!sent() && !s.verified) {
              <div><button type="button" class="btn btn-secondary btn-sm" (click)="code = ''; sent.set(true)">I have a code</button></div>
            }
            @if (sent()) {
              <form class="fields" (ngSubmit)="confirm()">
                <div class="form-field grow">
                  <label for="mail-code">Code from the message</label>
                  <input id="mail-code" name="mail-code" type="text" class="form-input" autocomplete="off" [(ngModel)]="code" required />
                </div>
                <button type="submit" class="btn btn-primary" [disabled]="busy()">It arrived</button>
              </form>
            }
          </section>
        }
      }
    </div>
  `,
  styles: [`
    .wide-form { max-width: 46rem; margin: 0; }
    .fields { display: flex; flex-wrap: wrap; gap: 0.9rem; align-items: flex-end; }
    .fields .form-field { min-width: 7rem; }
    .fields .grow { flex: 1 1 14rem; align-self: flex-start; }
  `]
})
export class MailComponent {
  private readonly state = inject(CloudStateService);
  readonly settings = signal<MailSettings | null>(null);
  readonly loaded = signal(false);
  readonly sent = signal(false);
  readonly busy = signal(false);
  readonly message = signal<{ tone: 'success' | 'error'; text: string } | null>(null);
  host = '';
  port = 465;
  encryption: 'tls' | 'starttls' = 'tls';
  username = '';
  password = '';
  sender = '';
  to = '';
  code = '';

  constructor() {
    void this.run(async () => {
      this.show(await this.state.client.getMailSettings());
      this.loaded.set(true);
    });
  }

  private show(s: MailSettings | null): void {
    this.settings.set(s);
    if (!s) return;
    this.host = s.host;
    this.port = s.port;
    this.encryption = s.encryption;
    this.username = s.username ?? '';
    this.sender = s.sender;
    this.password = '';
  }

  save(): Promise<void> {
    return this.run(async () => {
      this.show(
        await this.state.client.saveMailSettings({
          host: this.host,
          port: this.port,
          encryption: this.encryption,
          username: this.username.trim() || null,
          sender: this.sender,
          ...(this.password ? { password: this.password } : {})
        })
      );
      this.sent.set(false);
      this.message.set({ tone: 'success', text: this.settings()?.verified ? 'Saved.' : 'Saved. Now send a test message.' });
    });
  }

  test(): Promise<void> {
    return this.run(async () => {
      await this.state.client.sendTestMail(this.to);
      this.code = '';
      this.sent.set(true);
      this.message.set({ tone: 'success', text: `Sent to ${this.to}. Enter the code from the message.` });
    });
  }

  confirm(): Promise<void> {
    return this.run(async () => {
      this.show(await this.state.client.confirmTestMail(this.code));
      this.sent.set(false);
      this.message.set({ tone: 'success', text: 'Mail is ready.' });
    });
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.message.set(null);
    try {
      await action();
    } catch (err) {
      this.message.set({ tone: 'error', text: this.state.errorText(err) });
    } finally {
      this.busy.set(false);
    }
  }
}

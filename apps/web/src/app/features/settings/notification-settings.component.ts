import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { NoticeKind, NotificationSettings } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';

const NAMES: Record<NoticeKind, { title: string; text: string }> = {
  share: { title: 'Files shared with me', text: 'By a person, or through a workspace' },
  workspace: { title: 'New workspaces', text: 'When somebody adds me' },
  lock: { title: 'My locks', text: 'When an owner or manager ends a lock that I have on a file' },
  backup: { title: 'Backup problems', text: 'And trouble with the disk of the server. For administrators' }
};

@Component({
  selector: 'app-notification-settings',
  standalone: true,
  imports: [RouterLink],
  template: `
    <div class="page-stack narrow">
      <div>
        <h1>Notifications</h1>
        <p class="page-subtitle">In the app you find them behind the bell. Every change is saved at once.</p>
      </div>
      <div aria-live="polite">
        @if (error()) { <div class="alert-banner" data-tone="error"><span>{{ error() }}</span></div> }
      </div>
      @if (settings(); as s) {
        @if (!s.mailWorks) {
          <div class="alert-banner" data-tone="warning"><span>This server cannot send mail yet. {{ state.isAdmin() ? 'You can set it up in Administration, Outgoing mail.' : 'An administrator can set it up.' }}</span></div>
        } @else if (!s.hasAddress) {
          <div class="alert-banner" data-tone="warning">
            <span>Mails need an address, and you have none.</span>
            <a routerLink="/settings/account/mail" class="btn btn-secondary btn-sm">Add an address</a>
          </div>
        }
        <div class="surface-card table-card">
          <table>
            <thead><tr><th scope="col">Tell me about</th><th scope="col" class="way">In the app</th><th scope="col" class="way">Email</th></tr></thead>
            <tbody>
              @for (k of s.kinds; track k.kind) {
                <tr>
                  <th scope="row">{{ names[k.kind].title }}<small>{{ names[k.kind].text }}</small></th>
                  <td class="way"><input type="checkbox" role="switch" [attr.aria-label]="names[k.kind].title + ', in the app'" [checked]="k.inApp" (change)="save(k.kind, 'inApp', $event)" /></td>
                  <td class="way"><input type="checkbox" role="switch" [attr.aria-label]="names[k.kind].title + ', by email'" [checked]="k.mail" (change)="save(k.kind, 'mail', $event)" /></td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        <p class="page-subtitle">About shares and workspaces at most one mail of each kind comes in a quarter of an hour. Mails about your password, your address and your devices always come, because they protect your account.</p>
      } @else if (!error()) {
        <p role="status">Loading…</p>
      }
    </div>
  `,
  styles: [`
    table { width: 100%; border-collapse: collapse; }
    th, td { padding: 0.8rem 1rem; text-align: left; border-bottom: 1px solid var(--dainas-border-subtle); }
    tbody tr:last-child > * { border-bottom: 0; }
    tbody th { font-weight: 500; }
    small { display: block; color: var(--dainas-text-secondary); font-weight: 400; }
    .way { width: 6.5rem; text-align: center; }
    input { width: 24px; height: 24px; accent-color: var(--dainas-accent); cursor: pointer; }
    @media (max-width: 480px) { th, td { padding: 0.7rem 0.6rem; } .way { width: 4.2rem; } }
  `]
})
export class NotificationSettingsComponent {
  readonly state = inject(CloudStateService);
  readonly names = NAMES;
  readonly settings = signal<NotificationSettings | null>(null);
  private last: Promise<unknown> = Promise.resolve();
  readonly error = signal<string | null>(null);

  constructor() {
    void this.run(() => this.state.client.getNotificationSettings());
  }

  /** One after the other, so that the last click counts. */
  save(kind: NoticeKind, way: 'inApp' | 'mail', event: Event): void {
    const box = event.target as HTMLInputElement;
    const on = box.checked;
    this.last = this.last.then(async () => {
      if (!(await this.run(() => this.state.client.saveNotificationSetting({ kind, [way]: on })))) {
        box.checked = this.settings()?.kinds.find((k) => k.kind === kind)?.[way] ?? !on; // Back to what is stored
      }
    });
  }

  private async run(work: () => Promise<NotificationSettings>): Promise<boolean> {
    try {
      this.settings.set(await work());
      this.error.set(null);
      return true;
    } catch (err) {
      this.error.set(this.state.errorText(err));
      return false;
    }
  }
}

import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { AppOpens, AppPassword, NewAppPassword } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatWhen } from '../../core/format';
import { DialogComponent } from '../files/dialog.component';

const DAY = 86_400_000;
const UNUSED_AFTER_DAYS = 21;

/** Programs that open the files over WebDAV, each with a password of its own. */
@Component({
  selector: 'app-apps',
  standalone: true,
  imports: [FormsModule, DainasIconComponent, DialogComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>Other apps</h1>
          <p class="page-subtitle">File managers, backup scripts, calendars and phones can use this server too.</p>
        </div>
        <button type="button" class="btn btn-primary" (click)="ask('add')"><dainas-icon name="plus" [size]="18" /> New app password</button>
      </div>
      <div aria-live="polite">
        @if (message(); as m) { <div class="alert-banner" [attr.data-tone]="m.tone"><span>{{ m.text }}</span></div> }
      </div>

      <section class="surface-card" aria-labelledby="address-title">
        <h2 id="address-title">Addresses</h2>
        <p class="page-subtitle">Files, over WebDAV:</p>
        <div class="line">
          <span class="mono" id="dav-address">{{ address }}</span>
          <button type="button" class="btn btn-secondary btn-sm" (click)="copy(address, 'The address')"><dainas-icon name="copy" [size]="18" /> Copy address</button>
        </div>
        <p class="page-subtitle">Calendars and tasks over CalDAV, contacts over CardDAV. Most apps find the rest themselves:</p>
        <div class="line">
          <span class="mono" id="work-address">{{ workAddress }}</span>
          <button type="button" class="btn btn-secondary btn-sm" aria-label="Copy address for calendars and contacts" (click)="copy(workAddress, 'The address')"><dainas-icon name="copy" [size]="18" /> Copy address</button>
        </div>
        <p class="page-subtitle">Username: <strong>{{ state.user()?.username }}</strong>. Password: an app password from this page. The password of your account does not work there.</p>
        @if (!safe) { <div class="alert-banner" data-tone="warning"><span>This address has no HTTPS. Everybody on the way could read the password and everything else, and Windows and iPhones refuse it.</span></div> }
      </section>

      @if (made(); as m) {
        <section class="surface-card" aria-labelledby="made-title">
          <h2 id="made-title" tabindex="-1">Password for “{{ m.name }}”</h2>
          <div class="line">
            <span class="mono" id="app-password">{{ m.password }}</span>
            <button type="button" class="btn btn-secondary btn-sm" (click)="copy(m.password, 'The password')"><dainas-icon name="copy" [size]="18" /> Copy password</button>
          </div>
          <p class="page-subtitle">Shown only now. Use it for this one app. It never opens this website.</p>
          <div><button type="button" class="btn btn-secondary btn-sm" (click)="made.set(null)">Done</button></div>
        </section>
      }

      @for (p of unused(); track p.id) {
        <div class="alert-banner" data-tone="warning"><span>“{{ p.name }}” has not been used for {{ days(p) }} days. Remove it if you do not need it.</span></div>
      }
      <ul class="surface-card rows" aria-label="App passwords">
        @for (p of passwords(); track p.id) {
          <li>
            <dainas-icon name="link" />
            <div class="text">
              <strong>{{ p.name }}</strong>
              <small>{{ p.opens === 'work' ? 'May use your calendars, tasks and contacts.' : 'May use all your files.' }} Added {{ when(p.createdAt) }} · {{ p.lastUsedAt ? 'last used ' + when(p.lastUsedAt) : 'not used yet' }}</small>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Remove ' + p.name" (click)="ask(p)">Remove</button>
          </li>
        } @empty {
          <li class="none">{{ passwords() ? 'No app passwords yet.' : message()?.tone === 'error' ? 'This could not be loaded.' : 'Loading…' }}</li>
        }
      </ul>
    </div>
    @if (dialog(); as d) {
      <app-dialog [heading]="d === 'add' ? 'New app password' : 'Remove “' + d.name + '”?'" [locked]="busy()" (closed)="dialog.set(null)">
        <form (ngSubmit)="d === 'add' ? add() : remove(d)">
          @if (d === 'add') {
            <div class="form-field">
              <label for="app-name">Name</label>
              <input id="app-name" name="app-name" type="text" class="form-input" autocomplete="off" maxlength="80" [(ngModel)]="name" required aria-describedby="app-name-hint" />
              <span class="field-hint" id="app-name-hint">The app and where it runs, for example “Finder on MacBook”. Others see it when the app locks a file.</span>
            </div>
            <fieldset>
              <legend>What may it open?</legend>
              <label class="check"><input type="radio" name="opens" value="files" [(ngModel)]="opens" /> Files</label>
              <label class="check"><input type="radio" name="opens" value="work" [(ngModel)]="opens" /> Calendars, tasks and contacts</label>
            </fieldset>
          } @else {
            <p>{{ d.opens === 'work' ? 'The app can no longer reach your calendars, tasks and contacts. What it has copied stays where it is.' : 'The app can no longer reach your files. Files that it has copied stay where they are.' }}</p>
          }
          @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div> }
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="dialog.set(null)">Cancel</button>
            <button type="submit" class="btn" [class.btn-primary]="d === 'add'" [class.btn-danger]="d !== 'add'" [disabled]="busy()">{{ d === 'add' ? 'Create' : 'Remove' }}</button>
          </div>
        </form>
      </app-dialog>
    }
  `,
  styles: [`
    section { display: flex; flex-direction: column; gap: 0.75rem; }
    h2 { margin: 0; font-size: 1rem; }
    h2:focus { outline: none; }
    .line { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem 1rem; padding: 0.7rem 0.9rem; border-radius: var(--dainas-radius-sm); background: var(--dainas-bg-subtle); }
    .line .mono { overflow-wrap: anywhere; user-select: all; }
    p { margin: 0; }
    fieldset { margin: 0; padding: 0; border: 0; }
    legend { padding: 0; font-size: 0.85rem; font-weight: 600; }
  `]
})
export class AppsComponent {
  readonly state = inject(CloudStateService);
  readonly address = `${location.origin}/dav/files`;
  readonly workAddress = `${location.origin}/`;
  readonly safe = location.protocol === 'https:';
  readonly passwords = signal<AppPassword[] | null>(null);
  readonly unused = computed(() => (this.passwords() ?? []).filter((p) => this.days(p) >= UNUSED_AFTER_DAYS));
  readonly made = signal<NewAppPassword | null>(null);
  readonly dialog = signal<'add' | AppPassword | null>(null);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly message = signal<{ tone: 'success' | 'error'; text: string } | null>(null);
  readonly when = formatWhen;
  name = '';
  opens: AppOpens = 'files';

  constructor() {
    void this.load();
  }

  days(p: AppPassword): number {
    return Math.floor((Date.now() - Date.parse(p.lastUsedAt ?? p.createdAt)) / DAY);
  }

  private async load(): Promise<void> {
    try {
      this.passwords.set(await this.state.client.listAppPasswords());
    } catch (err) {
      this.message.set({ tone: 'error', text: this.state.errorText(err) });
    }
  }

  ask(what: 'add' | AppPassword): void {
    this.name = '';
    this.opens = 'files';
    this.error.set(null);
    this.dialog.set(what);
  }

  async copy(text: string, what: string): Promise<void> {
    // Without HTTPS browsers offer no clipboard. A click marks the whole text.
    const done = await navigator.clipboard?.writeText(text).then(() => true, () => false);
    this.message.set(done ? { tone: 'success', text: `${what} is copied.` } : { tone: 'error', text: `Your browser does not allow this. Click the text and copy it yourself.` });
  }

  add(): Promise<void> {
    return this.run(async () => {
      this.made.set(await this.state.client.createAppPassword(this.name, this.opens));
      this.message.set(null);
      setTimeout(() => document.getElementById('made-title')?.focus());
    });
  }

  remove(p: AppPassword): Promise<void> {
    return this.run(async () => {
      await this.state.client.removeAppPassword(p.id);
      if (this.made()?.id === p.id) this.made.set(null);
      this.message.set({ tone: 'success', text: `“${p.name}” is removed.` });
    });
  }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await action();
      this.dialog.set(null);
      await this.load();
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
